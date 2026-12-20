import json
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

import backend.src.app as app
import backend.src.v3_api as v3_api


class FixedDateTime(datetime):
    @classmethod
    def now(cls, tz=None):
        fixed = datetime(2026, 12, 19, 5, 0, tzinfo=timezone.utc)
        return fixed.astimezone(tz) if tz else fixed.replace(tzinfo=None)


class V3ApiTests(unittest.TestCase):
    def setUp(self):
        self.environment = dict(os.environ)
        self.datetime_patch = patch.object(v3_api, "datetime", FixedDateTime)
        self.datetime_patch.start()
        os.environ["THERMOSYNC_STORE"] = "memory"
        os.environ["THERMOSYNC_AUTH_SECRET"] = "test-auth-secret-that-is-long-enough"
        os.environ.pop("THERMOSYNC_TABLE", None)
        app._API_STORE = None
        app._API_STORE_CONFIG = None
        self.store = app._configured_store()

    def tearDown(self):
        self.datetime_patch.stop()
        os.environ.clear()
        os.environ.update(self.environment)
        app._API_STORE = None
        app._API_STORE_CONFIG = None

    def request(self, method, path, body=None, token=None, query=None, headers=None):
        request_headers = dict(headers or {})
        if token:
            request_headers["Authorization"] = f"Bearer {token}"
        event = {
            "httpMethod": method,
            "path": path,
            "queryStringParameters": query or {},
            "headers": request_headers,
        }
        if body is not None:
            event["body"] = json.dumps(body)
        response = app.handler(event, None)
        payload = json.loads(response["body"]) if response["body"] else {}
        return response["statusCode"], payload, response

    def signup(self, **overrides):
        data = {
            "email": "warden@example.test",
            "password": "winter-hacks-2026",
            "collegeName": "North & South College",
            "city": "Pune",
            "timeZone": "Asia/Kolkata",
        }
        data.update(overrides)
        return self.request("POST", "/api/org/signup", data)

    def add_published_hostel(self, college_id):
        hostel_id = "h_test"
        self.store.put(
            {
                "pk": f"HOSTEL#{hostel_id}",
                "sk": "META",
                "id": hostel_id,
                "collegeId": college_id,
                "name": "Block A",
                "published": True,
                "archived": False,
                "structure": {
                    "floors": [
                        {
                            "id": "floor_ground",
                            "label": "Ground",
                            "areas": [
                                {
                                    "id": "area_a",
                                    "name": "Bath Area A",
                                    "bathrooms": [
                                        {
                                            "id": "bath_a1",
                                            "label": "Bathroom 1",
                                            "archived": False,
                                        },
                                        {
                                            "id": "bath_a2",
                                            "label": "Bathroom 2",
                                            "archived": False,
                                        },
                                    ],
                                }
                            ],
                        }
                    ]
                },
                "userCount": 0,
            }
        )
        self.store.put(
            {
                "pk": f"HOSTELS#{college_id}",
                "sk": f"HOSTEL#{hostel_id}",
                "hostelId": hostel_id,
            }
        )
        return hostel_id

    def test_organizer_signup_and_login_issue_signed_sessions_without_storing_tokens(self):
        status, created, _ = self.signup()
        self.assertEqual(status, 200)
        organizer_id = created["organizerId"]
        account = self.store.get(f"ORG#{organizer_id}", "ACCOUNT")
        self.assertNotIn("tokenHash", account)
        self.assertNotIn("password", account)
        self.assertNotIn("winter-hacks-2026", json.dumps(account))

        status, profile, _ = self.request(
            "GET",
            "/api/org/me",
            token=f"{organizer_id}.{created['token']}",
        )
        self.assertEqual(status, 200)
        self.assertEqual(profile["college"]["inviteCode"], created["college"]["inviteCode"])

        status, login, _ = self.request(
            "POST",
            "/api/org/login",
            {"email": "WARDEN@example.test", "password": "winter-hacks-2026"},
        )
        self.assertEqual(status, 200)
        self.assertNotEqual(login["token"], created["token"])
        status, _, _ = self.request(
            "GET", "/api/org/me", token=f"{organizer_id}.{login['token']}"
        )
        self.assertEqual(status, 200)

    def test_same_college_requires_invite_code_and_email_is_unique(self):
        _, created, _ = self.signup()
        status, payload, _ = self.signup(email="another@example.test")
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "invite_required")

        status, joined, _ = self.signup(
            email="another@example.test",
            inviteCode=created["college"]["inviteCode"],
        )
        self.assertEqual(status, 200)
        self.assertEqual(joined["college"]["id"], created["college"]["id"])

        status, duplicate, _ = self.signup(inviteCode=created["college"]["inviteCode"])
        self.assertEqual(status, 409)
        self.assertEqual(duplicate["code"], "email_exists")

    def test_login_locks_after_five_failed_attempts(self):
        self.signup()
        for _ in range(4):
            status, _, _ = self.request(
                "POST",
                "/api/org/login",
                {"email": "warden@example.test", "password": "incorrect"},
            )
            self.assertEqual(status, 401)
        status, payload, _ = self.request(
            "POST",
            "/api/org/login",
            {"email": "warden@example.test", "password": "incorrect"},
        )
        self.assertEqual(status, 429)
        self.assertEqual(payload["code"], "login_locked")

        status, payload, _ = self.request(
            "POST",
            "/api/org/login",
            {"email": "warden@example.test", "password": "winter-hacks-2026"},
        )
        self.assertEqual(status, 429)
        self.assertEqual(payload["code"], "login_locked")

    def test_user_profile_token_is_hashed_and_role_scoped(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        status, result, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
                "studentId": "spoofed-user-id",
            },
        )
        self.assertEqual(status, 200)
        user_id = result["userId"]
        profile = self.store.get(f"USER#{user_id}", "PROFILE")
        self.assertNotIn(result["token"], json.dumps(profile))
        self.assertTrue(profile["tokenHash"])
        self.assertNotEqual(user_id, "spoofed-user-id")

        status, me, _ = self.request(
            "GET", "/api/me", token=f"{user_id}.{result['token']}"
        )
        self.assertEqual(status, 200)
        self.assertNotIn("tokenHash", me["profile"])
        self.assertEqual(me["location"]["college"]["id"], college_id)
        self.assertEqual(me["location"]["hostel"]["id"], hostel_id)
        self.assertEqual(me["location"]["floor"]["id"], "floor_ground")

        status, error, _ = self.request(
            "GET",
            "/api/org/me",
            token=f"{user_id}.{result['token']}",
        )
        self.assertEqual(status, 403)
        self.assertEqual(error["code"], "forbidden")
        self.assertEqual(self.store.get(f"COLLEGE#{college_id}", "META")["users"], 1)

    def test_user_profile_move_updates_hostel_floor_and_lookup_counters_atomically(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        first_hostel_id = self.add_published_hostel(college_id)
        _, created_user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": first_hostel_id,
                "floorId": "floor_ground",
            },
        )
        second_hostel_id = "h_second"
        second_hostel = {
            "pk": f"HOSTEL#{second_hostel_id}",
            "sk": "META",
            "id": second_hostel_id,
            "collegeId": college_id,
            "name": "Block B",
            "published": True,
            "archived": False,
            "structure": {
                "floors": [
                    {
                        "id": "floor_first",
                        "label": "1st",
                        "areas": [
                            {
                                "id": "area_b",
                                "name": "Bath Area B",
                                "bathrooms": [
                                    {
                                        "id": "bath_b1",
                                        "label": "Bathroom 1",
                                        "archived": False,
                                    }
                                ],
                            }
                        ],
                    }
                ]
            },
            "userCount": 0,
        }
        self.store.put(second_hostel)
        self.store.put(
            {
                "pk": f"HOSTELS#{college_id}",
                "sk": f"HOSTEL#{second_hostel_id}",
                "hostelId": second_hostel_id,
            }
        )
        self.store.put(
            {
                "pk": f"HOSTEL#{second_hostel_id}",
                "sk": "FLOOR#floor_first#COUNTER",
                "floorId": "floor_first",
                "users": 0,
            }
        )

        status, response, _ = self.request(
            "PUT",
            "/api/me",
            {
                "hostelId": second_hostel_id,
                "floorId": "floor_first",
            },
            f"{created_user['userId']}.{created_user['token']}",
        )

        self.assertEqual(status, 200)
        self.assertEqual(response["profile"]["hostelId"], second_hostel_id)
        self.assertEqual(
            self.store.get(f"HOSTEL#{first_hostel_id}", "META")["userCount"], 0
        )
        self.assertEqual(self.store.get(f"HOSTEL#{second_hostel_id}", "META")["userCount"], 1)
        self.assertEqual(
            self.store.get(f"HOSTEL#{first_hostel_id}", "FLOOR#floor_ground#COUNTER")[
                "users"
            ],
            0,
        )
        self.assertEqual(
            self.store.get(f"HOSTEL#{second_hostel_id}", "FLOOR#floor_first#COUNTER")[
                "users"
            ],
            1,
        )
        index = self.store.get(f"USERS#{college_id}", f"USER#{created_user['userId']}")
        self.assertEqual(index["hostelId"], second_hostel_id)

    def test_booking_uses_server_slots_is_idempotent_and_enforces_global_quota(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        _, created_user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        token = f"{created_user['userId']}.{created_user['token']}"
        today = FixedDateTime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
        status, first_day, first_response = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=token,
            query={"date": today},
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(first_day["slots"]), 53)
        self.assertEqual(first_day["slots"][0]["id"], f"bath_a1_{today.replace('-', '')}_0000")
        status, _, not_modified = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=token,
            query={"date": today},
            headers={"If-None-Match": first_response["headers"]["ETag"]},
        )
        self.assertEqual(status, 304)
        self.assertEqual(not_modified["body"], "")

        now = FixedDateTime.now(timezone.utc)
        first_slot = next(
            slot
            for slot in first_day["slots"]
            if slot["status"] == "available"
            and datetime.fromisoformat(slot["startAt"].replace("Z", "+00:00")) > now
        )
        status, first_book, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{first_slot['id']}/book",
            {"studentId": "spoofed"},
            token,
        )
        self.assertEqual(status, 200, first_book)
        own_slot = next(
            slot for slot in first_book["slots"] if slot["id"] == first_slot["id"]
        )
        self.assertTrue(own_slot["mine"])
        self.assertEqual(len(own_slot["bookingCode"]), 6)

        status, repeated, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{first_slot['id']}/book",
            {},
            token,
        )
        self.assertEqual(status, 200)
        repeated_slot = next(
            slot for slot in repeated["slots"] if slot["id"] == first_slot["id"]
        )
        self.assertEqual(repeated_slot["bookingCode"], own_slot["bookingCode"])

        status, second_day, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a2/slots",
            token=token,
            query={"date": today},
        )
        second_slot = next(
            slot
            for slot in second_day["slots"]
            if slot["status"] == "available"
            and datetime.fromisoformat(slot["startAt"].replace("Z", "+00:00")) > now
        )
        status, _, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a2/slots/{second_slot['id']}/book",
            {},
            token,
        )
        self.assertEqual(status, 200)

        third_slot = next(
            slot
            for slot in first_book["slots"]
            if slot["status"] == "available"
            and datetime.fromisoformat(slot["startAt"].replace("Z", "+00:00")) > now
        )
        status, payload, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{third_slot['id']}/book",
            {},
            token,
        )
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "daily_limit")
        quota = self.store.get(
            f"USERDAY#{created_user['userId']}#{today}", "QUOTA"
        )
        self.assertEqual(quota["used"], 2)
        profile = self.store.get(f"USER#{created_user['userId']}", "PROFILE")
        self.assertEqual(profile["booked"], 2)
        self.assertEqual(sum(profile["hourHistogram"]), 2)

    def test_waitlist_identity_is_private_and_cancel_promotes_with_pin_checkin(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        users = []
        for _ in range(2):
            _, created, _ = self.request(
                "POST",
                "/api/users",
                {
                    "collegeId": college_id,
                    "hostelId": hostel_id,
                    "floorId": "floor_ground",
                },
            )
            users.append(created)
        owner_token = f"{users[0]['userId']}.{users[0]['token']}"
        waiter_token = f"{users[1]['userId']}.{users[1]['token']}"
        today = "2026-12-19"
        status, owner_slots, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=owner_token,
            query={"date": today},
        )
        self.assertEqual(status, 200)
        now = FixedDateTime.now(timezone.utc)
        target = next(
            slot
            for slot in owner_slots["slots"]
            if slot["status"] == "available"
            and datetime.fromisoformat(slot["startAt"].replace("Z", "+00:00")) > now
        )
        status, booked, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{target['id']}/book",
            {},
            owner_token,
        )
        pin = next(slot for slot in booked["slots"] if slot["id"] == target["id"])[
            "bookingCode"
        ]

        status, other_view, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=waiter_token,
            query={"date": today},
        )
        other_slot = next(
            slot for slot in other_view["slots"] if slot["id"] == target["id"]
        )
        self.assertFalse(other_slot["mine"])
        self.assertNotIn("bookingCode", other_slot)
        self.assertNotIn("studentId", other_slot)

        status, waitlisted, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{target['id']}/waitlist",
            {"studentId": "spoofed"},
            waiter_token,
        )
        self.assertEqual(status, 200)
        waiting_slot = next(
            slot for slot in waitlisted["slots"] if slot["id"] == target["id"]
        )
        self.assertEqual(waiting_slot["myWaitlistPosition"], 1)
        self.assertEqual(waiting_slot["waitlistCount"], 1)

        status, cancelled, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{target['id']}/cancel",
            {"bookingCode": pin},
            owner_token,
        )
        self.assertEqual(status, 200)
        promoted_view = next(
            slot for slot in cancelled["slots"] if slot["id"] == target["id"]
        )
        self.assertFalse(promoted_view["mine"])
        self.assertNotIn("bookingCode", promoted_view)
        status, promoted, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=waiter_token,
            query={"date": today},
        )
        promoted_slot = next(
            slot for slot in promoted["slots"] if slot["id"] == target["id"]
        )
        self.assertTrue(promoted_slot["mine"])
        self.assertNotEqual(promoted_slot["bookingCode"], pin)

        day = self.store.get(f"BATH#bath_a1", f"DAY#{today}")
        stored = next(slot for slot in day["slots"] if slot["id"] == target["id"])
        start = (now - timedelta(minutes=1)).isoformat().replace("+00:00", "Z")
        end = (now + timedelta(minutes=19)).isoformat().replace("+00:00", "Z")
        stored.update(
            {
                "startAt": start,
                "endAt": end,
                "checkInDeadline": (now + timedelta(minutes=1))
                .isoformat()
                .replace("+00:00", "Z"),
            }
        )
        self.store.put(day, expected_rev=day["rev"])
        status, checked_in, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{target['id']}/check-in",
            {"bookingCode": promoted_slot["bookingCode"]},
            waiter_token,
        )
        self.assertEqual(status, 200)
        self.assertIn("checked in", checked_in["message"])
        owner_profile = self.store.get(f"USER#{users[0]['userId']}", "PROFILE")
        waiter_profile = self.store.get(f"USER#{users[1]['userId']}", "PROFILE")
        self.assertEqual(owner_profile["cancelled"], 1)
        self.assertEqual(waiter_profile["booked"], 1)
        self.assertEqual(waiter_profile["checkedIn"], 1)

    def test_concurrent_users_cannot_book_the_same_server_slot(self):
        _, organizer, _ = self.signup()
        hostel_id = self.add_published_hostel(organizer["college"]["id"])
        users = []
        for _ in range(2):
            _, created, _ = self.request(
                "POST",
                "/api/users",
                {
                    "collegeId": organizer["college"]["id"],
                    "hostelId": hostel_id,
                    "floorId": "floor_ground",
                },
            )
            users.append(created)
        today = "2026-12-19"
        _, slots, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=f"{users[0]['userId']}.{users[0]['token']}",
            query={"date": today},
        )
        now = FixedDateTime.now(timezone.utc)
        slot = next(
            item
            for item in slots["slots"]
            if item["status"] == "available"
            and datetime.fromisoformat(item["startAt"].replace("Z", "+00:00")) > now
        )
        responses = []

        def reserve(user):
            responses.append(
                self.request(
                    "POST",
                    f"/api/bathrooms/bath_a1/slots/{slot['id']}/book",
                    {},
                    f"{user['userId']}.{user['token']}",
                )[0]
            )

        import threading

        threads = [threading.Thread(target=reserve, args=(user,)) for user in users]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(responses.count(200), 1)
        self.assertEqual(responses.count(409), 1)

    def test_availability_insights_and_organizer_overview_expose_only_aggregates(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        _, created_user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        user_token = f"{created_user['userId']}.{created_user['token']}"

        status, availability, _ = self.request(
            "GET",
            f"/api/hostels/{hostel_id}/availability",
            token=user_token,
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(availability["bathrooms"]), 2)
        self.assertTrue(
            all("openSessionCount" in bathroom for bathroom in availability["bathrooms"])
        )

        status, insights, _ = self.request(
            "GET",
            "/api/areas/area_a/insights",
            token=user_token,
            query={"range": "today"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(insights["insights"]["range"], "today")
        self.assertNotIn("studentId", json.dumps(insights))

        status, personal, _ = self.request(
            "GET", "/api/me/stats", token=user_token
        )
        self.assertEqual(status, 200)
        self.assertEqual(personal["stats"]["quotaRemainingToday"], 2)

        organizer_token = f"{organizer['organizerId']}.{organizer['token']}"
        status, overview, _ = self.request(
            "GET", "/api/org/overview", token=organizer_token
        )
        self.assertEqual(status, 200)
        self.assertEqual(overview["totalUsers"], 1)
        self.assertEqual(overview["newUsersThisWeek"], 1)
        self.assertEqual(overview["userBreakdown"][0]["users"], 1)
        self.assertNotIn("studentId", json.dumps(overview))
        self.assertNotIn("bookingCode", json.dumps(overview))

    def test_floor_insights_and_personal_summary_include_scoped_history(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        hostel = self.store.get(f"HOSTEL#{hostel_id}", "META")
        hostel["structure"]["floors"][0]["areas"].append(
            {
                "id": "area_b",
                "name": "Bath Area B",
                "bathrooms": [
                    {"id": "bath_b1", "label": "Bathroom 1", "archived": False}
                ],
            }
        )
        self.store.put(hostel, expected_rev=hostel["rev"])
        _, user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        token = f"{user['userId']}.{user['token']}"

        status, result, _ = self.request(
            "GET",
            "/api/areas/floor_ground/insights",
            token=token,
            query={"scope": "floor", "range": "today"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            {item["areaId"] for item in result["insights"]["bathrooms"]},
            {"area_a", "area_b"},
        )
        self.assertIn("rules", result["insights"])

        profile = self.store.get(f"USER#{user['userId']}", "PROFILE")
        profile.update(
            {
                "booked": 3,
                "checkedIn": 1,
                "missed": 1,
                "cancelled": 1,
                "hourHistogram": [0] * 18 + [3] + [0] * 5,
            }
        )
        self.store.put(profile, expected_rev=profile["rev"])
        self.store.put(
            {
                "pk": "BATH#bath_a1",
                "sk": "DAY#2026-12-18",
                "slots": [
                    {
                        "bookingHistory": [
                            {
                                "studentId": user["userId"],
                                "sessionDate": "2026-12-18",
                                "status": "completed",
                            },
                            {
                                "studentId": user["userId"],
                                "sessionDate": "2026-12-18",
                                "status": "missed",
                            },
                        ]
                    }
                ],
            },
            expected_rev=0,
        )
        status, result, _ = self.request("GET", "/api/me/stats", token=token)
        self.assertEqual(status, 200)
        self.assertEqual(result["stats"]["favoriteHour"], 18)
        self.assertEqual(result["stats"]["checkInRatePercent"], 50)
        self.assertEqual(result["stats"]["yesterdayActivity"]["total"], 2)
        self.assertEqual(result["stats"]["yesterdayActivity"]["attended"], 1)
        self.assertEqual(result["stats"]["yesterdayActivity"]["missed"], 1)

    def test_demo_bootstrap_seed_and_reset_are_limited_to_demo_college(self):
        os.environ["THERMOSYNC_DEMO_TOOLS"] = "false"
        status, disabled, _ = self.request("POST", "/api/demo/bootstrap")
        self.assertEqual(status, 403)
        self.assertEqual(disabled["code"], "demo_disabled")

        os.environ["THERMOSYNC_DEMO_TOOLS"] = "true"
        status, demo, _ = self.request("POST", "/api/demo/bootstrap")
        self.assertEqual(status, 200)
        hostel = self.store.get(f"HOSTEL#{demo['hostelId']}", "META")
        floors = hostel["structure"]["floors"]
        self.assertEqual(len(floors), 3)
        self.assertEqual(
            sum(len(area["bathrooms"]) for floor in floors for area in floor["areas"]),
            18,
        )

        _, demo_user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": demo["collegeId"],
                "hostelId": demo["hostelId"],
                "floorId": floors[0]["id"],
            },
        )
        demo_token = f"{demo_user['userId']}.{demo_user['token']}"
        status, seeded, _ = self.request(
            "POST", "/api/demo/seed", token=demo_token
        )
        self.assertEqual(status, 200)
        self.assertGreater(seeded["seeded"], 0)
        self.assertNotIn("bookingCode", json.dumps(seeded))

        _, other_organizer, _ = self.signup(
            email="other@example.test",
            collegeName="Different College",
            city="Pune",
        )
        other_hostel = self.add_published_hostel(other_organizer["college"]["id"])
        _, other_user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": other_organizer["college"]["id"],
                "hostelId": other_hostel,
                "floorId": "floor_ground",
            },
        )
        status, forbidden, _ = self.request(
            "POST",
            "/api/demo/reset",
            token=f"{other_user['userId']}.{other_user['token']}",
        )
        self.assertEqual(status, 403)
        self.assertEqual(forbidden["code"], "forbidden")

        status, reset, _ = self.request(
            "POST", "/api/demo/reset", token=demo_token
        )
        self.assertEqual(status, 200)
        self.assertGreater(reset["resetDays"], 0)
        for bathroom in (
            bathroom
            for floor in floors
            for area in floor["areas"]
            for bathroom in area["bathrooms"]
        ):
            day = self.store.get(
                f"BATH#{bathroom['id']}", "DAY#2026-12-19"
            )
            if day:
                self.assertTrue(
                    all(slot["status"] in ("available", "cleaning") for slot in day["slots"])
                )

    def test_user_reservations_return_only_private_bookings_for_all_floor_bathrooms(self):
        _, organizer, _ = self.signup()
        hostel_id = self.add_published_hostel(organizer["college"]["id"])
        _, owner, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": organizer["college"]["id"],
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        _, other, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": organizer["college"]["id"],
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        owner_token = f"{owner['userId']}.{owner['token']}"
        today = FixedDateTime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
        _, day, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=owner_token,
            query={"date": today},
        )
        now = FixedDateTime.now(timezone.utc)
        slot = next(
            candidate
            for candidate in day["slots"]
            if candidate["status"] == "available"
            and datetime.fromisoformat(candidate["startAt"].replace("Z", "+00:00")) > now
        )
        status, _, _ = self.request(
            "POST",
            f"/api/bathrooms/bath_a1/slots/{slot['id']}/book",
            token=owner_token,
        )
        self.assertEqual(status, 200)

        status, result, _ = self.request(
            "GET", "/api/me/reservations", token=owner_token
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(result["reservations"]), 1)
        reservation = result["reservations"][0]
        self.assertEqual(reservation["areaName"], "Bath Area A")
        self.assertEqual(reservation["bathroomLabel"], "Bathroom 1")
        self.assertEqual(len(reservation["bookingCode"]), 6)
        self.assertNotIn("studentId", json.dumps(result))

        status, other_result, _ = self.request(
            "GET",
            "/api/me/reservations",
            token=f"{other['userId']}.{other['token']}",
        )
        self.assertEqual(status, 200)
        self.assertEqual(other_result["reservations"], [])

    def test_slots_support_etags_and_archived_floors_return_users_to_onboarding(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        _, user, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        user_token = f"{user['userId']}.{user['token']}"

        status, profile, _ = self.request("GET", "/api/me", token=user_token)
        self.assertEqual(status, 200)
        self.assertFalse(profile["onboardingRequired"])

        status, slots, response = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=user_token,
        )
        self.assertEqual(status, 200)
        etag = response["headers"]["ETag"]
        self.assertTrue(slots["slots"])
        status, unchanged, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=user_token,
            headers={"If-None-Match": etag},
        )
        self.assertEqual(status, 304)
        self.assertEqual(unchanged, {})

        organizer_token = f"{organizer['organizerId']}.{organizer['token']}"
        replacement_structure = {
            "floors": [
                {
                    "label": "First",
                    "areas": [
                        {
                            "name": "Bath Area B",
                            "bathrooms": [{"label": "Bathroom 1"}],
                        }
                    ],
                }
            ]
        }
        status, _, _ = self.request(
            "PUT",
            f"/api/org/hostels/{hostel_id}",
            {"structure": replacement_structure},
            token=organizer_token,
        )
        self.assertEqual(status, 200)
        status, profile, _ = self.request("GET", "/api/me", token=user_token)
        self.assertEqual(status, 200)
        self.assertTrue(profile["onboardingRequired"])
        self.assertEqual(profile["onboardingStep"], "floor")

    def test_loading_a_day_marks_no_shows_and_promotes_the_first_waitlisted_user(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        hostel_id = self.add_published_hostel(college_id)
        _, owner, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        _, waitlisted, _ = self.request(
            "POST",
            "/api/users",
            {
                "collegeId": college_id,
                "hostelId": hostel_id,
                "floorId": "floor_ground",
            },
        )
        now = FixedDateTime.now(timezone.utc)
        start = now - timedelta(minutes=3, seconds=30)
        end = start + timedelta(minutes=20)
        slot = {
            "id": f"bath_a1_{now.astimezone(ZoneInfo('Asia/Kolkata')).strftime('%Y%m%d_%H%M')}",
            "startAt": start.isoformat().replace("+00:00", "Z"),
            "endAt": end.isoformat().replace("+00:00", "Z"),
            "status": "booked",
            "studentId": owner["userId"],
            "bookingCode": "ABC123",
            "bookedAt": (start - timedelta(minutes=10)).isoformat().replace("+00:00", "Z"),
            "checkInDeadline": (start + timedelta(minutes=3)).isoformat().replace(
                "+00:00", "Z"
            ),
            "waitlist": [
                {
                    "studentId": waitlisted["userId"],
                    "bookingCode": "DEF456",
                    "joinedAt": (start - timedelta(minutes=5)).isoformat().replace(
                        "+00:00", "Z"
                    ),
                }
            ],
            "bookingHistory": [
                {
                    "studentId": owner["userId"],
                    "bookedAt": (start - timedelta(minutes=10))
                    .isoformat()
                    .replace("+00:00", "Z"),
                    "sessionDate": now.astimezone(ZoneInfo("Asia/Kolkata"))
                    .date()
                    .isoformat(),
                    "status": "booked",
                }
            ],
        }
        local_date = now.astimezone(ZoneInfo("Asia/Kolkata")).date().isoformat()
        self.store.put(
            {
                "pk": "BATH#bath_a1",
                "sk": f"DAY#{local_date}",
                "slots": [slot],
            }
        )

        status, response, _ = self.request(
            "GET",
            "/api/bathrooms/bath_a1/slots",
            token=f"{owner['userId']}.{owner['token']}",
        )
        self.assertEqual(status, 200)
        self.assertEqual(response["slots"][0]["status"], "booked")
        self.assertFalse(response["slots"][0]["mine"])
        self.assertEqual(
            self.store.get(f"USER#{owner['userId']}", "PROFILE")["missed"],
            1,
        )
        self.assertEqual(
            self.store.get(f"USER#{waitlisted['userId']}", "PROFILE")["booked"],
            1,
        )
        quota = self.store.get(
            f"USERDAY#{waitlisted['userId']}#{local_date}", "QUOTA"
        )
        self.assertEqual(quota["used"], 1)

    def test_colleges_with_same_name_are_distinguished_by_city(self):
        _, pune_college, _ = self.signup(collegeName="Twin College", city="Pune")
        _, mumbai_college, _ = self.signup(
            email="mumbai@example.test",
            collegeName="Twin College",
            city="Mumbai",
        )
        self.assertNotEqual(
            pune_college["college"]["id"],
            mumbai_college["college"]["id"],
        )

        status, payload, _ = self.signup(
            email="another-pune@example.test",
            collegeName="Twin College",
            city="PUNE",
        )
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "invite_required")

    def test_setup_rejects_control_characters_in_college_and_structure_labels(self):
        status, payload, _ = self.signup(collegeName="North\nSouth College")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_input")

        _, organizer, _ = self.signup()
        token = f"{organizer['organizerId']}.{organizer['token']}"
        status, payload, _ = self.request(
            "POST",
            "/api/org/hostels",
            {
                "name": "Block A",
                "structure": {
                    "floors": [
                        {
                            "label": "Ground\tFloor",
                            "areas": [
                                {
                                    "name": "Bath Area A",
                                    "bathrooms": [{"label": "Bathroom 1"}],
                                }
                            ],
                        }
                    ]
                },
            },
            token,
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "invalid_structure")

    def test_college_search_only_returns_ready_colleges_and_never_exposes_invites(self):
        _, organizer, _ = self.signup()
        college_id = organizer["college"]["id"]
        self.add_published_hostel(college_id)

        status, result, _ = self.request(
            "GET", "/api/colleges", query={"q": "north and south"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(len(result["colleges"]), 1)
        self.assertEqual(result["colleges"][0]["id"], college_id)
        self.assertNotIn("inviteCode", json.dumps(result))

        status, result, _ = self.request("GET", "/api/status")
        self.assertEqual(status, 200)
        self.assertTrue(result["ready"])
        self.assertEqual(result["collegeCount"], 1)

    def test_organizer_hostel_setup_publishes_and_preserves_archived_ids(self):
        _, organizer, _ = self.signup()
        token = f"{organizer['organizerId']}.{organizer['token']}"
        structure = {
            "floors": [
                {
                    "label": "Ground",
                    "areas": [
                        {
                            "name": "Bath Area A",
                            "bathrooms": [{"label": "Bathroom 1"}],
                        }
                    ],
                }
            ]
        }
        status, created, _ = self.request(
            "POST",
            "/api/org/hostels",
            {"name": "Block A", "structure": structure},
            token,
        )
        self.assertEqual(status, 200)
        hostel = created["hostel"]
        hostel_id = hostel["id"]
        old_bathroom = hostel["structure"]["floors"][0]["areas"][0]["bathrooms"][0]

        status, unpublished, _ = self.request(
            "GET",
            f"/api/colleges/{organizer['college']['id']}/hostels",
        )
        self.assertEqual(status, 200)
        self.assertEqual(unpublished["hostels"], [])

        status, published, _ = self.request(
            "POST",
            f"/api/org/hostels/{hostel_id}/publish",
            token=token,
        )
        self.assertEqual(status, 200)
        self.assertTrue(published["hostel"]["published"])

        changed_structure = {
            "floors": [
                {
                    "id": hostel["structure"]["floors"][0]["id"],
                    "label": "Ground Floor",
                    "areas": [
                        {
                            "id": hostel["structure"]["floors"][0]["areas"][0]["id"],
                            "name": "Bath Area A",
                            "bathrooms": [{"label": "Bathroom 2"}],
                        }
                    ],
                }
            ]
        }
        status, updated, _ = self.request(
            "PUT",
            f"/api/org/hostels/{hostel_id}",
            {"structure": changed_structure},
            token,
        )
        self.assertEqual(status, 200)
        updated_bathrooms = updated["hostel"]["structure"]["floors"][0]["areas"][0]["bathrooms"]
        archived = next(item for item in updated_bathrooms if item["id"] == old_bathroom["id"])
        active = next(item for item in updated_bathrooms if not item["archived"])
        self.assertTrue(archived["archived"])
        self.assertNotEqual(active["id"], old_bathroom["id"])

    def test_archiving_a_bathroom_with_an_active_reservation_is_blocked(self):
        _, organizer, _ = self.signup()
        token = f"{organizer['organizerId']}.{organizer['token']}"
        hostel_id = self.add_published_hostel(organizer["college"]["id"])
        now = FixedDateTime.now(ZoneInfo("Asia/Kolkata"))
        start = now + timedelta(minutes=10)
        end = start + timedelta(minutes=20)
        bathroom_id = "bath_a1"
        local_date = now.date().isoformat()
        self.store.put(
            {
                "pk": f"BATH#{bathroom_id}",
                "sk": f"DAY#{local_date}",
                "slots": [
                    {
                        "id": "test-slot",
                        "status": "booked",
                        "endAt": end.astimezone(timezone.utc).isoformat(),
                    }
                ],
            }
        )
        changed_structure = {
            "floors": [
                {
                    "id": "floor_ground",
                    "label": "Ground",
                    "areas": [
                        {
                            "id": "area_a",
                            "name": "Bath Area A",
                            "bathrooms": [{"label": "Bathroom 2"}],
                        }
                    ],
                }
            ]
        }

        status, payload, _ = self.request(
            "PUT",
            f"/api/org/hostels/{hostel_id}",
            {"structure": changed_structure},
            token,
        )
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "active_reservations")
        self.assertFalse(self.store.get(f"HOSTEL#{hostel_id}", "META")["archived"])

    def test_body_limit_and_invalid_authentication_are_explicit(self):
        large_body = {"data": "x" * (10 * 1024)}
        status, payload, _ = self.request("POST", "/api/users", large_body)
        self.assertEqual(status, 413)
        self.assertEqual(payload["code"], "body_too_large")

        status, payload, _ = self.request("GET", "/api/me")
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "unauthorized")

        status, payload, _ = self.request(
            "GET",
            "/api/org/me",
            token="o_malformed.☃",
        )
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], "invalid_token")


if __name__ == "__main__":
    unittest.main()
