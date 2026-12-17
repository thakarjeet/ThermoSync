import unittest
from datetime import datetime, timedelta, timezone
import threading

import backend.src.app as app
from backend.src.app import (
    ApiError,
    _book,
    _check_in,
    _expire_no_shows,
    _waitlist,
)


class BookingRulesTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)
        self.slot = {
            "id": "slot-1",
            "geyserId": "wing-a",
            "startAt": (self.now + timedelta(minutes=10)).isoformat(),
            "endAt": (self.now + timedelta(minutes=30)).isoformat(),
            "status": "available",
            "bookingCode": None,
            "bookedAt": None,
            "checkInDeadline": None,
        }

    def test_booking_creates_code_and_check_in_deadline(self):
        message = _book([self.slot], "slot-1", self.now, "student-1")

        self.assertIn("reserved", message)
        self.assertEqual(self.slot["status"], "booked")
        self.assertEqual(len(self.slot["bookingCode"]), 6)
        self.assertEqual(
            self.slot["checkInDeadline"],
            (self.now + timedelta(minutes=13)).isoformat(),
        )

    def test_booking_rejects_an_already_reserved_slot(self):
        self.slot["status"] = "booked"

        with self.assertRaises(ApiError) as error:
            _book([self.slot], "slot-1", self.now, "student-1")

        self.assertEqual(error.exception.status_code, 409)

    def test_booking_respects_reheating_gap_for_the_same_geyser(self):
        previous = {
            "id": "previous",
            "geyserId": "wing-a",
            "startAt": (self.now + timedelta(minutes=-3)).isoformat(),
            "endAt": (self.now + timedelta(minutes=9)).isoformat(),
            "status": "booked",
        }

        with self.assertRaises(ApiError) as error:
            _book([previous, self.slot], "slot-1", self.now, "student-1")

        self.assertEqual(error.exception.status_code, 409)
        self.assertIn("reheating gap", error.exception.message)

    def test_booking_is_allowed_when_exactly_one_reheating_gap_apart(self):
        now = datetime(2026, 12, 17, 5, 1, tzinfo=timezone(timedelta(hours=5, minutes=30)))
        previous = {
            "id": "previous",
            "geyserId": "wing-a",
            "startAt": (now - timedelta(minutes=1)).isoformat(),
            "endAt": (now + timedelta(minutes=19)).isoformat(),
            "status": "booked",
        }
        self.slot["startAt"] = (now + timedelta(minutes=21)).isoformat()
        self.slot["endAt"] = (now + timedelta(minutes=41)).isoformat()

        message = _book([previous, self.slot], "slot-1", now, "student-1")

        self.assertIn("reserved", message)
        self.assertEqual(self.slot["status"], "booked")

    def test_booking_rejects_reheating_gap_before_a_later_reservation(self):
        following = {
            "id": "following",
            "geyserId": "wing-a",
            "startAt": (self.now + timedelta(minutes=31)).isoformat(),
            "endAt": (self.now + timedelta(minutes=51)).isoformat(),
            "status": "booked",
        }
        self.slot["startAt"] = (self.now + timedelta(minutes=10)).isoformat()
        self.slot["endAt"] = (self.now + timedelta(minutes=30)).isoformat()

        with self.assertRaises(ApiError) as error:
            _book([self.slot, following], "slot-1", self.now, "student-1")

        self.assertEqual(error.exception.status_code, 409)
        self.assertIn("reheating gap", error.exception.message)

    def test_no_show_without_waitlist_closes_the_session(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "bookedAt": self.now.isoformat(),
                "checkInDeadline": (self.now + timedelta(minutes=3)).isoformat(),
            }
        )

        changed = _expire_no_shows(
            [self.slot], self.now + timedelta(minutes=4)
        )

        self.assertTrue(changed)
        self.assertEqual(self.slot["status"], "missed")
        self.assertEqual(self.slot["bookingCode"], "ABC123")

    def test_two_daily_bookings_are_allowed_but_a_third_is_rejected(self):
        slots = []
        for index in range(3):
            start = self.now + timedelta(minutes=10 + index * 22)
            slots.append(
                {
                    "id": f"slot-{index}",
                    "geyserId": f"wing-{index}",
                    "startAt": start.isoformat(),
                    "endAt": (start + timedelta(minutes=20)).isoformat(),
                    "status": "available",
                }
            )

        _book(slots, "slot-0", self.now, "student-1")
        _book(slots, "slot-1", self.now, "student-1")

        with self.assertRaises(ApiError) as error:
            _book(slots, "slot-2", self.now, "student-1")

        self.assertEqual(error.exception.status_code, 409)
        self.assertIn("two sessions", error.exception.message)

    def test_first_waitlisted_resident_gets_two_minute_check_in_offer(self):
        _book([self.slot], "slot-1", self.now, "original")
        initial_deadline = datetime.fromisoformat(self.slot["checkInDeadline"])
        _waitlist([self.slot], "slot-1", self.now, "waiting-1")
        waitlist_code = self.slot["waitlist"][0]["bookingCode"]
        _waitlist([self.slot], "slot-1", self.now, "waiting-2")

        changed = _expire_no_shows(
            [self.slot], initial_deadline + timedelta(seconds=1)
        )

        self.assertTrue(changed)
        self.assertEqual(self.slot["status"], "booked")
        self.assertEqual(self.slot["studentId"], "waiting-1")
        self.assertEqual(self.slot["bookingCode"], waitlist_code)
        self.assertEqual(self.slot["waitlist"], [])
        self.assertEqual(
            self.slot["checkInDeadline"],
            (initial_deadline + timedelta(minutes=2)).isoformat(),
        )
        self.assertTrue(self.slot["waitlistClosed"])

        message = _check_in(
            [self.slot],
            "slot-1",
            waitlist_code,
            initial_deadline + timedelta(minutes=1),
            "waiting-1",
        )

        self.assertIn("checked in", message)
        self.assertEqual(self.slot["status"], "checked_in")

    def test_promoted_waitlist_no_show_closes_session_after_five_minutes(self):
        _book([self.slot], "slot-1", self.now, "original")
        initial_deadline = datetime.fromisoformat(self.slot["checkInDeadline"])
        _waitlist([self.slot], "slot-1", self.now, "waiting-1")

        _expire_no_shows(
            [self.slot], initial_deadline + timedelta(seconds=1)
        )
        changed = _expire_no_shows(
            [self.slot], initial_deadline + timedelta(minutes=2, seconds=1)
        )

        self.assertTrue(changed)
        self.assertEqual(self.slot["status"], "missed")
        self.assertTrue(self.slot["waitlistClosed"])
        self.assertEqual(self.slot["waitlist"], [])
        with self.assertRaises(ApiError):
            _waitlist(
                [self.slot],
                "slot-1",
                initial_deadline + timedelta(minutes=2, seconds=2),
                "waiting-2",
            )

    def test_check_in_requires_the_matching_code(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
                "studentId": None,
            }
        )

        with self.assertRaises(ApiError) as error:
            _check_in(
                [self.slot],
                "slot-1",
                "WRONG1",
                self.now + timedelta(minutes=10),
            )

        self.assertEqual(error.exception.status_code, 403)
        self.assertEqual(self.slot["status"], "booked")

    def test_check_in_marks_the_reservation(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
                "studentId": None,
            }
        )

        message = _check_in(
            [self.slot],
            "slot-1",
            "ABC123",
            self.now + timedelta(minutes=10),
        )

        self.assertIn("checked in", message)
        self.assertEqual(self.slot["status"], "checked_in")

    def test_checked_in_booking_is_never_released_as_a_no_show(self):
        self.slot.update(
            {
                "status": "checked_in",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
                "endAt": (self.now + timedelta(minutes=30)).isoformat(),
            }
        )

        changed = _expire_no_shows(
            [self.slot],
            self.now + timedelta(minutes=30),
        )

        self.assertTrue(changed)
        self.assertEqual(self.slot["status"], "completed")

    def test_check_in_is_rejected_before_slot_start(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
            }
        )

        with self.assertRaises(ApiError) as error:
            _check_in([self.slot], "slot-1", "ABC123", self.now)

        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.slot["status"], "booked")

    def test_check_in_is_allowed_at_exact_deadline(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "startAt": self.now.isoformat(),
                "checkInDeadline": (self.now + timedelta(minutes=3)).isoformat(),
                "endAt": (self.now + timedelta(minutes=20)).isoformat(),
            }
        )

        message = _check_in(
            [self.slot],
            "slot-1",
            "ABC123",
            self.now + timedelta(minutes=3),
        )

        self.assertIn("checked in", message)

    def test_check_in_is_rejected_after_deadline_and_closes_slot(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "startAt": self.now.isoformat(),
                "checkInDeadline": (self.now + timedelta(minutes=3)).isoformat(),
                "endAt": (self.now + timedelta(minutes=20)).isoformat(),
            }
        )

        with self.assertRaises(ApiError) as error:
            _check_in(
                [self.slot],
                "slot-1",
                "ABC123",
                self.now + timedelta(minutes=3, seconds=1),
            )

        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.slot["status"], "missed")

    def test_reheating_gap_is_independent_per_geyser(self):
        previous = {
            "id": "previous",
            "geyserId": "wing-b",
            "startAt": (self.now + timedelta(minutes=0)).isoformat(),
            "endAt": (self.now + timedelta(minutes=7)).isoformat(),
            "status": "booked",
        }

        message = _book(
            [previous, self.slot],
            "slot-1",
            self.now,
            "student-1",
            reheating_gap_minutes=5,
        )

        self.assertIn("reserved", message)

    def test_authenticated_identity_must_match_booking_owner(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "startAt": self.now.isoformat(),
                "checkInDeadline": (self.now + timedelta(minutes=3)).isoformat(),
                "studentId": "student-1",
            }
        )

        with self.assertRaises(ApiError) as error:
            _check_in(
                [self.slot],
                "slot-1",
                "ABC123",
                self.now,
                "student-2",
            )

        self.assertEqual(error.exception.status_code, 403)
        self.assertEqual(self.slot["status"], "booked")

    def test_simultaneous_booking_attempts_allow_only_one_success(self):
        slots = [dict(self.slot)]
        successes = []
        failures = []

        def attempt():
            try:
                _book(slots, "slot-1", self.now, "student-1")
                successes.append(True)
            except ApiError as error:
                failures.append(error.status_code)

        threads = [threading.Thread(target=attempt) for _ in range(20)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(len(successes), 1)
        self.assertEqual(len(failures), 19)

    def test_duplicate_check_in_is_rejected(self):
        self.slot.update(
            {
                "status": "checked_in",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
            }
        )

        with self.assertRaises(ApiError) as error:
            _check_in(
                [self.slot],
                "slot-1",
                "ABC123",
                self.now + timedelta(minutes=10),
            )

        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.slot["status"], "checked_in")

    def test_invalid_slot_payload_is_rejected_by_handler(self):
        app._SERVER_SLOTS = None
        event = {
            "body": '{"slots": [{"id": "", "geyserId": "wing-a"}], "slotId": "slot-1"}',
            "path": "/api/book",
            "isBase64Encoded": False,
        }

        response = app.handler(event, None)

        self.assertEqual(response["statusCode"], 400)

    def test_client_schedule_hides_other_residents_codes_and_identities(self):
        private_slot = {
            "id": "slot-1",
            "studentId": "student-1",
            "bookingCode": "ABC123",
            "bookingHistory": [
                {"studentId": "student-1", "bookedAt": self.now.isoformat()},
                {"studentId": "student-2", "bookedAt": self.now.isoformat()},
            ],
            "waitlist": [
                {
                    "studentId": "student-1",
                    "bookingCode": "WAIT01",
                    "joinedAt": self.now.isoformat(),
                },
                {
                    "studentId": "student-2",
                    "bookingCode": "WAIT02",
                    "joinedAt": self.now.isoformat(),
                },
            ],
        }

        visible = app._client_slots([private_slot], "student-2")[0]

        self.assertIsNone(visible["studentId"])
        self.assertIsNone(visible["bookingCode"])
        self.assertEqual(
            visible["bookingHistory"],
            [{"studentId": "student-2", "bookedAt": self.now.isoformat()}],
        )
        self.assertEqual(
            visible["waitlist"],
            [{"joinedAt": self.now.isoformat()}, {"studentId": "student-2", "bookingCode": "WAIT02", "joinedAt": self.now.isoformat()}],
        )

    def test_handler_ignores_stale_client_state(self):
        app._SERVER_SLOTS = None
        now = app._now()
        initial = dict(self.slot)
        initial["status"] = "available"
        initial["startAt"] = (now + timedelta(minutes=10)).isoformat()
        initial["endAt"] = (now + timedelta(minutes=30)).isoformat()
        event = {
            "body": __import__("json").dumps(
                {"slots": [initial], "slotId": "slot-1", "studentId": "student-1"}
            ),
            "path": "/api/book",
            "isBase64Encoded": False,
        }

        first = app.handler(event, None)
        stale = dict(initial)
        stale["status"] = "available"
        stale["bookingCode"] = None
        event["body"] = __import__("json").dumps(
            {"slots": [stale], "slotId": "slot-1", "studentId": "student-1"}
        )
        second = app.handler(event, None)

        self.assertEqual(first["statusCode"], 200)
        self.assertEqual(second["statusCode"], 409)

    def test_handler_serializes_simultaneous_bookings(self):
        app._SERVER_SLOTS = None
        first_slot = dict(self.slot)
        now = app._now()
        first_slot["startAt"] = (now + timedelta(minutes=10)).isoformat()
        first_slot["endAt"] = (now + timedelta(minutes=30)).isoformat()
        responses = []
        lock = threading.Lock()

        def attempt():
            event = {
                "body": __import__("json").dumps(
                    {"slots": [first_slot], "slotId": "slot-1", "studentId": "student-1"}
                ),
                "path": "/api/book",
                "isBase64Encoded": False,
            }
            response = app.handler(event, None)
            with lock:
                responses.append(response["statusCode"])

        threads = [threading.Thread(target=attempt) for _ in range(20)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(responses.count(200), 1)
        self.assertEqual(responses.count(409), 19)


if __name__ == "__main__":
    unittest.main()
