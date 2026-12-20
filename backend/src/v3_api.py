import hashlib
import hmac
import json
import os
import re
import secrets
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

if __package__:
    from .scheduling import generate_daily_slots
    from .security import (
        IdentityError,
        authenticated_principal,
        issue_organizer_token,
        issue_token,
        normalized_email,
        normalized_name,
        password_digest,
        verify_password,
    )
    from .store import StoreConflict, StoreError
else:
    from scheduling import generate_daily_slots
    from security import (
        IdentityError,
        authenticated_principal,
        issue_organizer_token,
        issue_token,
        normalized_email,
        normalized_name,
        password_digest,
        verify_password,
    )
    from store import StoreConflict, StoreError


class ApiError(Exception):
    def __init__(self, status_code, message, code):
        self.status_code = status_code
        self.message = message
        self.code = code


def _server_time():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _response(status_code, payload):
    payload.setdefault("serverTime", _server_time())
    return {
        "statusCode": status_code,
        "headers": {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": os.getenv(
                "THERMOSYNC_ALLOWED_ORIGIN", "http://localhost:5173"
            ),
            "Access-Control-Allow-Headers": "Content-Type,Authorization,If-None-Match",
            "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
        },
        "body": json.dumps(payload, ensure_ascii=False),
    }


def _body(event):
    body = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raise ApiError(400, "Encoded request bodies are not supported.", "invalid_body")
    if isinstance(body, str):
        if len(body.encode("utf-8")) > 10 * 1024:
            raise ApiError(413, "Request bodies must be 10 KB or smaller.", "body_too_large")
        try:
            body = json.loads(body)
        except ValueError as error:
            raise ApiError(400, "The request body is not valid JSON.", "invalid_json") from error
    if not isinstance(body, dict):
        raise ApiError(400, "The request body must be a JSON object.", "invalid_body")
    return body


def _query(event):
    params = event.get("queryStringParameters")
    if isinstance(params, dict):
        return params
    raw = event.get("rawQueryString", "")
    return {key: values[-1] for key, values in parse_qs(raw).items()}


def _required_text(data, name, maximum, minimum=1):
    value = data.get(name)
    if not isinstance(value, str):
        raise ApiError(400, f"{name} is required.", "invalid_input")
    if any(unicodedata.category(char) == "Cc" for char in value):
        raise ApiError(400, f"{name} must not contain control characters.", "invalid_input")
    value = " ".join(value.split())
    if not minimum <= len(value) <= maximum:
        raise ApiError(400, f"{name} must be between {minimum} and {maximum} characters.", "invalid_input")
    return value


def _college(store, college_id):
    item = store.get(f"COLLEGE#{college_id}", "META")
    if not item:
        raise ApiError(404, "We couldn't find that college.", "not_found")
    return item


def _hostel(store, hostel_id):
    item = store.get(f"HOSTEL#{hostel_id}", "META")
    if not item:
        raise ApiError(404, "We couldn't find that hostel.", "not_found")
    return item


def _clean_label(value, field):
    if not isinstance(value, str):
        raise ApiError(400, f"{field} is required.", "invalid_structure")
    if any(unicodedata.category(char) == "Cc" for char in value):
        raise ApiError(400, f"{field} must not contain control characters.", "invalid_structure")
    value = " ".join(value.split())
    if not 1 <= len(value) <= 80:
        raise ApiError(400, f"{field} must be between 1 and 80 characters.", "invalid_structure")
    return value


def _new_structure_id(prefix):
    return f"{prefix}_{secrets.token_hex(4)}"


def _choose_structure_id(value, existing, prefix):
    if value is None:
        return _new_structure_id(prefix)
    if not isinstance(value, str) or value not in existing:
        raise ApiError(400, "Structure IDs cannot be changed or reused.", "invalid_structure_id")
    return value


def _sanitize_structure(value, previous=None):
    if not isinstance(value, dict) or not isinstance(value.get("floors"), list):
        raise ApiError(400, "Structure must contain a floors list.", "invalid_structure")
    requested_floors = value["floors"]
    if not 1 <= len(requested_floors) <= 30:
        raise ApiError(400, "A hostel must have between 1 and 30 floors.", "floor_limit")
    previous_floors = {
        floor["id"]: floor for floor in (previous or {}).get("floors", [])
    }
    floor_names = set()
    result = []
    for floor_input in requested_floors:
        if not isinstance(floor_input, dict):
            raise ApiError(400, "Each floor must be an object.", "invalid_structure")
        floor_id = _choose_structure_id(
            floor_input.get("id"), previous_floors, "fl"
        )
        label = _clean_label(floor_input.get("label"), "Floor label")
        normalized_label = normalized_name(label)
        if normalized_label in floor_names:
            raise ApiError(400, "Floor names must be unique within a hostel.", "duplicate_floor")
        floor_names.add(normalized_label)
        area_inputs = floor_input.get("areas")
        if not isinstance(area_inputs, list) or not 1 <= len(area_inputs) <= 12:
            raise ApiError(400, "Each floor must have between 1 and 12 bath areas.", "area_limit")
        previous_floor = previous_floors.get(floor_id, {})
        previous_areas = {
            area["id"]: area for area in previous_floor.get("areas", [])
        }
        area_names = set()
        areas = []
        for area_input in area_inputs:
            if not isinstance(area_input, dict):
                raise ApiError(400, "Each bath area must be an object.", "invalid_structure")
            area_id = _choose_structure_id(area_input.get("id"), previous_areas, "ba")
            name = _clean_label(area_input.get("name"), "Bath area name")
            normalized_area_name = normalized_name(name)
            if normalized_area_name in area_names:
                raise ApiError(
                    400,
                    "Bath area names must be unique within a floor.",
                    "duplicate_area",
                )
            area_names.add(normalized_area_name)
            bathroom_inputs = area_input.get("bathrooms")
            if not isinstance(bathroom_inputs, list) or not 1 <= len(bathroom_inputs) <= 20:
                raise ApiError(
                    400,
                    "Each bath area must have between 1 and 20 bathrooms.",
                    "bathroom_limit",
                )
            previous_area = previous_areas.get(area_id, {})
            previous_bathrooms = {
                bathroom["id"]: bathroom
                for bathroom in previous_area.get("bathrooms", [])
            }
            bathroom_names = set()
            bathrooms = []
            for bathroom_input in bathroom_inputs:
                if not isinstance(bathroom_input, dict):
                    raise ApiError(400, "Each bathroom must be an object.", "invalid_structure")
                bathroom_id = _choose_structure_id(
                    bathroom_input.get("id"), previous_bathrooms, "bath"
                )
                bathroom_label = _clean_label(
                    bathroom_input.get("label"), "Bathroom label"
                )
                normalized_bathroom = normalized_name(bathroom_label)
                if normalized_bathroom in bathroom_names:
                    raise ApiError(
                        400,
                        "Bathroom labels must be unique within a bath area.",
                        "duplicate_bathroom",
                    )
                bathroom_names.add(normalized_bathroom)
                previous_bathroom = previous_bathrooms.get(bathroom_id, {})
                bathrooms.append(
                    {
                        "id": bathroom_id,
                        "label": bathroom_label,
                        "archived": bool(previous_bathroom.get("archived", False)),
                    }
                )
            bathroom_ids = {bathroom["id"] for bathroom in bathrooms}
            bathrooms.extend(
                {**bathroom, "archived": True}
                for bathroom_id, bathroom in previous_bathrooms.items()
                if bathroom_id not in bathroom_ids
            )
            areas.append(
                {
                    "id": area_id,
                    "name": name,
                    "archived": bool(previous_areas.get(area_id, {}).get("archived", False)),
                    "bathrooms": bathrooms,
                }
            )
        area_ids = {area["id"] for area in areas}
        areas.extend(
            {
                **area,
                "archived": True,
                "bathrooms": [
                    {**bathroom, "archived": True}
                    for bathroom in area.get("bathrooms", [])
                ],
            }
            for area_id, area in previous_areas.items()
            if area_id not in area_ids
        )
        result.append(
            {
                "id": floor_id,
                "label": label,
                "archived": bool(previous_floors.get(floor_id, {}).get("archived", False)),
                "areas": areas,
            }
        )
    floor_ids = {floor["id"] for floor in result}
    result.extend(
        {
            **floor,
            "archived": True,
            "areas": [
                {
                    **area,
                    "archived": True,
                    "bathrooms": [
                        {**bathroom, "archived": True}
                        for bathroom in area.get("bathrooms", [])
                    ],
                }
                for area in floor.get("areas", [])
            ],
        }
        for floor_id, floor in previous_floors.items()
        if floor_id not in floor_ids
    )
    total_bathrooms = sum(
        len(area.get("bathrooms", []))
        for floor in result
        for area in floor.get("areas", [])
    )
    if len(result) > 30 or any(len(floor.get("areas", [])) > 12 for floor in result):
        raise ApiError(400, "The hostel exceeds its floor or bath-area limit.", "structure_limit")
    if any(
        len(area.get("bathrooms", [])) > 20
        for floor in result
        for area in floor.get("areas", [])
    ):
        raise ApiError(400, "A bath area cannot have more than 20 bathrooms.", "bathroom_limit")
    if total_bathrooms > 600:
        raise ApiError(400, "A hostel cannot have more than 600 bathrooms.", "bathroom_cap")
    return {"floors": result}


def _active_bathrooms(hostel):
    structure = hostel.get("structure") or {}
    return [
        bathroom
        for floor in structure.get("floors", [])
        if not floor.get("archived")
        for area in floor.get("areas", [])
        if not area.get("archived")
        for bathroom in area.get("bathrooms", [])
        if not bathroom.get("archived")
    ]


def _published_hostels(store, college_id):
    return [
        hostel
        for ref in store.query(f"HOSTELS#{college_id}", "HOSTEL#")
        if (hostel := store.get(f"HOSTEL#{ref['hostelId']}", "META"))
        and hostel.get("published")
        and not hostel.get("archived")
        and _active_bathrooms(hostel)
    ]


def _public_hostel(hostel):
    structure = hostel.get("structure") or {}
    return {
        "id": hostel["id"],
        "name": hostel["name"],
        "floors": [
            {"id": floor["id"], "label": floor["label"]}
            for floor in structure.get("floors", [])
            if not floor.get("archived")
            and any(
                not area.get("archived")
                and any(
                    not bathroom.get("archived")
                    for bathroom in area.get("bathrooms", [])
                )
                for area in floor.get("areas", [])
            )
        ],
    }


def _public_structure(hostel):
    source = hostel.get("structure") or {}
    return {
        "floors": [
            {
                **{key: value for key, value in floor.items() if key != "areas"},
                "areas": [
                    {
                        **{key: value for key, value in area.items() if key != "bathrooms"},
                        "bathrooms": [
                            bathroom
                            for bathroom in area.get("bathrooms", [])
                            if not bathroom.get("archived")
                        ],
                    }
                    for area in floor.get("areas", [])
                    if not area.get("archived")
                    and any(
                        not bathroom.get("archived")
                        for bathroom in area.get("bathrooms", [])
                    )
                ],
            }
            for floor in source.get("floors", [])
            if not floor.get("archived")
            and any(
                not area.get("archived")
                and any(
                    not bathroom.get("archived")
                    for bathroom in area.get("bathrooms", [])
                )
                for area in floor.get("areas", [])
            )
        ]
    }


def _safe_college(college, hostel_count):
    return {
        "id": college["id"],
        "name": college["name"],
        "city": college.get("city") or "",
        "hostelCount": hostel_count,
    }


def _org_principal(event, store):
    principal = authenticated_principal(event, store)
    if principal["role"] != "organizer":
        raise ApiError(403, "This action is only available to organizers.", "forbidden")
    return principal


def _create_organizer(store, data):
    email = normalized_email(_required_text(data, "email", 254))
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ApiError(400, "Enter a valid email address.", "invalid_email")
    password = data.get("password")
    if not isinstance(password, str) or len(password) < 8 or len(password) > 1024:
        raise ApiError(400, "Password must be at least 8 characters.", "invalid_password")
    college_name = _required_text(data, "collegeName", 80, 3)
    normalized = normalized_name(college_name)
    if len(normalized) < 3:
        raise ApiError(400, "College name must be at least 3 characters.", "invalid_college")
    city = data.get("city", "")
    if (
        not isinstance(city, str)
        or len(city) > 80
        or any(unicodedata.category(char) == "Cc" for char in city)
    ):
        raise ApiError(400, "City must be 80 characters or fewer.", "invalid_city")
    city = " ".join(city.split())
    time_zone = data.get("timeZone", "UTC")
    if not isinstance(time_zone, str):
        raise ApiError(400, "Choose a valid time zone.", "invalid_time_zone")
    try:
        ZoneInfo(time_zone)
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise ApiError(400, "Choose a valid time zone.", "invalid_time_zone") from error

    email_pk = f"ORG_EMAIL#{hashlib.sha256(email.encode('utf-8')).hexdigest()}"
    if store.get(email_pk, "ACCOUNT"):
        raise ApiError(409, "An organizer account already uses this email.", "email_exists")

    matches = [
        store.get(f"COLLEGE#{reference['collegeId']}", "META")
        for reference in store.query("COLLEGE_INDEX")
        if reference.get("normalizedName") == normalized
        and reference.get("normalizedCity", "") == normalized_name(city)
    ]
    matches = [college for college in matches if college]
    if matches:
        college = matches[0]
        invite = data.get("inviteCode")
        if not isinstance(invite, str) or not hmac.compare_digest(
            invite.upper(), college.get("inviteCode", "")
        ):
            raise ApiError(
                409,
                "This college already has a ThermoSync account. Ask its organizer for the invite code.",
                "invite_required",
            )
    else:
        college_id = f"c_{secrets.token_hex(6)}"
        college = {
            "pk": f"COLLEGE#{college_id}",
            "sk": "META",
            "id": college_id,
            "name": college_name,
            "normalizedName": normalized,
            "city": city,
            "normalizedCity": normalized_name(city),
            "timeZone": time_zone,
            "inviteCode": secrets.token_hex(4).upper(),
            "users": 0,
            "hostelCount": 0,
            "createdAt": _server_time(),
        }

    organizer_id = f"o_{secrets.token_hex(8)}"
    token = issue_organizer_token(organizer_id)
    account = {
        "pk": f"ORG#{organizer_id}",
        "sk": "ACCOUNT",
        "id": organizer_id,
        "email": email,
        "collegeId": college["id"],
        "passwordHash": password_digest(password),
        "createdAt": _server_time(),
    }
    email_index = {
        "pk": email_pk,
        "sk": "ACCOUNT",
        "organizerId": organizer_id,
    }
    operations = [{"item": account, "expected_rev": 0}, {"item": email_index, "expected_rev": 0}]
    if not matches:
        college_index = {
            "pk": "COLLEGE_INDEX",
            "sk": f"{normalized}#{normalized_name(city)}",
            "gsi1pk": "COLLEGES",
            "gsi1sk": (
                f"{normalized}#{normalized_name(city)}#{college['id']}"
            ),
            "collegeId": college["id"],
            "normalizedName": normalized,
            "normalizedCity": normalized_name(city),
        }
        operations.extend(
            [
                {"item": college, "expected_rev": 0},
                {"item": college_index, "expected_rev": 0},
            ]
        )
    try:
        store.transact(operations)
    except StoreConflict as error:
        raise ApiError(409, "Someone else just updated this college. Try again.", "conflict") from error
    return {
        "organizerId": organizer_id,
        "token": token,
        "college": {
            "id": college["id"],
            "name": college["name"],
            "city": college.get("city", ""),
            "timeZone": college["timeZone"],
            "inviteCode": college["inviteCode"],
        },
    }


def _login_organizer(store, data):
    email = normalized_email(_required_text(data, "email", 254))
    password = data.get("password")
    if not isinstance(password, str):
        raise ApiError(400, "Email and password are required.", "invalid_input")
    email_pk = f"ORG_EMAIL#{hashlib.sha256(email.encode('utf-8')).hexdigest()}"
    index = store.get(email_pk, "ACCOUNT")
    now = int(time.time())
    attempt_pk = f"LOGIN#{hashlib.sha256(email.encode('utf-8')).hexdigest()}"
    attempts = store.get(attempt_pk, "ATTEMPTS") or {
        "pk": attempt_pk,
        "sk": "ATTEMPTS",
        "failures": 0,
    }
    if attempts.get("lockedUntil", 0) > now:
        raise ApiError(429, "Too many failed sign-in attempts. Try again in 15 minutes.", "login_locked")
    account = store.get(f"ORG#{index['organizerId']}", "ACCOUNT") if index else None
    valid = account and verify_password(password, account.get("passwordHash"))
    if not valid:
        failures = int(attempts.get("failures", 0)) + 1
        attempts.update({"failures": failures})
        if failures >= 5:
            attempts.update({"lockedUntil": now + 15 * 60, "ttl": now + 15 * 60})
        store.put(attempts, expected_rev=attempts.get("rev", 0))
        if failures >= 5:
            raise ApiError(429, "Too many failed sign-in attempts. Try again in 15 minutes.", "login_locked")
        raise ApiError(401, "Email or password is incorrect.", "invalid_credentials")

    token = issue_organizer_token(account["id"])
    account["lastSeenAt"] = _server_time()
    store.put(account, expected_rev=account.get("rev", 0))
    store.put(
        {"pk": attempt_pk, "sk": "ATTEMPTS", "failures": 0},
        expected_rev=attempts.get("rev", 0),
    )
    college = _college(store, account["collegeId"])
    return {
        "organizerId": account["id"],
        "token": token,
        "college": {
            "id": college["id"],
            "name": college["name"],
            "city": college.get("city", ""),
            "timeZone": college["timeZone"],
            "inviteCode": college["inviteCode"],
        },
    }


def _create_user(store, data):
    college_id = _required_text(data, "collegeId", 80)
    hostel_id = _required_text(data, "hostelId", 80)
    floor_id = _required_text(data, "floorId", 80)
    college = _college(store, college_id)
    hostel = _hostel(store, hostel_id)
    if (
        hostel.get("collegeId") != college_id
        or not hostel.get("published")
        or hostel.get("archived")
    ):
        raise ApiError(400, "Choose a published hostel from your college.", "invalid_hostel")
    structure = hostel.get("structure") or {}
    floor = next(
        (
            candidate
            for candidate in structure.get("floors", [])
            if candidate.get("id") == floor_id and not candidate.get("archived")
        ),
        None,
    )
    if not floor or not any(
        not area.get("archived")
        and any(not bathroom.get("archived") for bathroom in area.get("bathrooms", []))
        for area in floor.get("areas", [])
    ):
        raise ApiError(400, "Choose a floor with an active bathroom.", "invalid_floor")

    user_id = f"u_{secrets.token_hex(8)}"
    token, token_hash = issue_token()
    now = _server_time()
    profile = {
        "pk": f"USER#{user_id}",
        "sk": "PROFILE",
        "id": user_id,
        "collegeId": college_id,
        "hostelId": hostel_id,
        "floorId": floor_id,
        "tokenHash": token_hash,
        "createdAt": now,
        "lastSeenAt": now,
        "booked": 0,
        "cancelled": 0,
        "checkedIn": 0,
        "missed": 0,
        "hourHistogram": [0] * 24,
    }
    floor_counter_pk = f"HOSTEL#{hostel_id}"
    floor_counter_sk = f"FLOOR#{floor_id}#COUNTER"
    floor_counter = store.get(floor_counter_pk, floor_counter_sk) or {
        "pk": floor_counter_pk,
        "sk": floor_counter_sk,
        "floorId": floor_id,
        "users": 0,
    }
    floor_counter["users"] = int(floor_counter.get("users", 0)) + 1
    index = {
        "pk": f"USERS#{college_id}",
        "sk": f"USER#{user_id}",
        "hostelId": hostel_id,
        "floorId": floor_id,
        "createdAt": now,
    }
    college["users"] = int(college.get("users", 0)) + 1
    hostel["userCount"] = int(hostel.get("userCount", 0)) + 1
    try:
        store.transact(
            [
                {"item": profile, "expected_rev": 0},
                {"item": index, "expected_rev": 0},
                {"item": college, "expected_rev": college.get("rev", 0)},
                {"item": hostel, "expected_rev": hostel.get("rev", 0)},
                {
                    "item": floor_counter,
                    "expected_rev": floor_counter.get("rev", 0),
                },
            ]
        )
    except StoreConflict as error:
        raise ApiError(409, "Someone else just updated your profile. Please retry.", "conflict") from error
    return {"userId": user_id, "token": token, "profile": _public_profile(profile)}


def _update_user_profile(store, principal, data):
    profile = principal["item"]
    target = {
        "collegeId": data.get("collegeId", profile["collegeId"]),
        "hostelId": data.get("hostelId", profile["hostelId"]),
        "floorId": data.get("floorId", profile["floorId"]),
    }
    if any(not isinstance(value, str) or not value.strip() for value in target.values()):
        raise ApiError(400, "Choose a college, hostel, and floor.", "invalid_profile")
    college = _college(store, target["collegeId"])
    hostel = _hostel(store, target["hostelId"])
    if (
        hostel.get("collegeId") != college["id"]
        or not hostel.get("published")
        or hostel.get("archived")
    ):
        raise ApiError(400, "Choose a published hostel from your college.", "invalid_hostel")
    floor = next(
        (
            candidate
            for candidate in (hostel.get("structure") or {}).get("floors", [])
            if candidate.get("id") == target["floorId"] and not candidate.get("archived")
        ),
        None,
    )
    if not floor or not any(
        not area.get("archived")
        and any(not bathroom.get("archived") for bathroom in area.get("bathrooms", []))
        for area in floor.get("areas", [])
    ):
        raise ApiError(400, "Choose a floor with an active bathroom.", "invalid_floor")

    profile_changes = any(
        profile[key] != value for key, value in target.items()
    )
    updated_profile = {**profile, **target, "lastSeenAt": _server_time()}
    operations = []
    if profile_changes:
        old_index_key = (
            f"USERS#{profile['collegeId']}",
            f"USER#{profile['id']}",
        )
        new_index_key = (f"USERS#{college['id']}", f"USER#{profile['id']}")
        old_index = store.get(*old_index_key)
        if old_index_key == new_index_key:
            operations.append(
                {
                    "item": {
                        **(old_index or {
                            "pk": old_index_key[0],
                            "sk": old_index_key[1],
                        }),
                        "hostelId": hostel["id"],
                        "floorId": floor["id"],
                    },
                    "expected_rev": (old_index or {}).get("rev", 0),
                }
            )
        else:
            new_index = {
                "pk": new_index_key[0],
                "sk": new_index_key[1],
                "hostelId": hostel["id"],
                "floorId": floor["id"],
                "createdAt": profile.get("createdAt", _server_time()),
            }
            operations.extend(
                [
                    {
                        "action": "delete",
                        "key": {"pk": old_index_key[0], "sk": old_index_key[1]},
                        "expected_rev": (old_index or {}).get("rev", 0),
                    },
                    {"item": new_index, "expected_rev": 0},
                ]
            )

        old_dimensions = (
            (f"COLLEGE#{profile['collegeId']}", "META", "users"),
            (f"HOSTEL#{profile['hostelId']}", "META", "userCount"),
            (
                f"HOSTEL#{profile['hostelId']}",
                f"FLOOR#{profile['floorId']}#COUNTER",
                "users",
            ),
        )
        new_dimensions = (
            (f"COLLEGE#{college['id']}", "META", "users"),
            (f"HOSTEL#{hostel['id']}", "META", "userCount"),
            (f"HOSTEL#{hostel['id']}", f"FLOOR#{floor['id']}#COUNTER", "users"),
        )
        deltas = {}
        for pk, sk, field in old_dimensions:
            deltas.setdefault((pk, sk, field), 0)
            deltas[(pk, sk, field)] -= 1
        for pk, sk, field in new_dimensions:
            deltas.setdefault((pk, sk, field), 0)
            deltas[(pk, sk, field)] += 1
        for (pk, sk, field), delta in deltas.items():
            if delta == 0:
                continue
            current = store.get(pk, sk) or {"pk": pk, "sk": sk, field: 0}
            updated = {**current, field: int(current.get(field, 0)) + delta}
            if updated[field] < 0:
                raise ApiError(409, "Profile counters are out of sync.", "counter_conflict")
            operations.append(
                {"item": updated, "expected_rev": current.get("rev", 0)}
            )
    operations.append(
        {
            "item": updated_profile,
            "expected_rev": profile.get("rev", 0),
        }
    )
    try:
        store.transact(operations)
    except StoreConflict as error:
        raise ApiError(409, "Someone else just updated your profile. Refresh and retry.", "conflict") from error
    return {"profile": _public_profile(updated_profile)}


def _organizer_for_college(event, store, college_id):
    principal = _org_principal(event, store)
    if principal["item"].get("collegeId") != college_id:
        raise ApiError(403, "You cannot manage another college's hostels.", "forbidden")
    return principal


def _hostels_for_college(store, college_id):
    return [
        hostel
        for reference in store.query(f"HOSTELS#{college_id}", "HOSTEL#")
        if (hostel := store.get(f"HOSTEL#{reference['hostelId']}", "META"))
    ]


def _new_hostel(store, event, data):
    principal = _org_principal(event, store)
    college_id = principal["item"]["collegeId"]
    name = _clean_label(data.get("name"), "Hostel name")
    hostels = _hostels_for_college(store, college_id)
    if len(hostels) >= 30:
        raise ApiError(400, "A college cannot have more than 30 hostels.", "hostel_limit")
    if any(normalized_name(hostel["name"]) == normalized_name(name) for hostel in hostels):
        raise ApiError(409, "Hostel names must be unique within a college.", "duplicate_hostel")
    structure = _sanitize_structure(data.get("structure"))
    hostel_id = f"h_{secrets.token_hex(6)}"
    hostel = {
        "pk": f"HOSTEL#{hostel_id}",
        "sk": "META",
        "id": hostel_id,
        "collegeId": college_id,
        "name": name,
        "published": False,
        "archived": False,
        "structure": structure,
        "userCount": 0,
        "createdAt": _server_time(),
        "updatedAt": _server_time(),
    }
    college = _college(store, college_id)
    college["hostelCount"] = int(college.get("hostelCount", 0)) + 1
    operations = [
        {"item": hostel, "expected_rev": 0},
        {
            "item": {
                "pk": f"HOSTELS#{college_id}",
                "sk": f"HOSTEL#{hostel_id}",
                "hostelId": hostel_id,
            },
            "expected_rev": 0,
        },
        {"item": college, "expected_rev": college.get("rev", 0)},
    ]
    operations.extend(_floor_counter_creates(hostel_id, structure))
    try:
        store.transact(operations)
    except StoreConflict as error:
        raise ApiError(409, "Someone else just updated this college. Try again.", "conflict") from error
    return {"hostel": _private_hostel(hostel)}


def _floor_counter_creates(hostel_id, structure):
    return [
        {
            "item": {
                "pk": f"HOSTEL#{hostel_id}",
                "sk": f"FLOOR#{floor['id']}#COUNTER",
                "floorId": floor["id"],
                "users": 0,
            },
            "expected_rev": 0,
        }
        for floor in structure["floors"]
    ]


def _private_hostel(hostel):
    return {
        "id": hostel["id"],
        "collegeId": hostel["collegeId"],
        "name": hostel["name"],
        "published": hostel["published"],
        "archived": hostel["archived"],
        "structure": hostel["structure"],
        "userCount": hostel.get("userCount", 0),
    }


def _update_hostel(store, event, hostel_id, data):
    hostel = _hostel(store, hostel_id)
    _organizer_for_college(event, store, hostel["collegeId"])
    if hostel.get("archived"):
        raise ApiError(409, "An archived hostel cannot be edited.", "archived")
    name = _clean_label(data.get("name", hostel["name"]), "Hostel name")
    others = [
        candidate
        for candidate in _hostels_for_college(store, hostel["collegeId"])
        if candidate["id"] != hostel_id
    ]
    if any(normalized_name(candidate["name"]) == normalized_name(name) for candidate in others):
        raise ApiError(409, "Hostel names must be unique within a college.", "duplicate_hostel")
    structure = _sanitize_structure(
        data.get("structure", hostel["structure"]),
        previous=hostel["structure"],
    )
    updated_preview = {**hostel, "structure": structure}
    old_active = {bathroom["id"] for bathroom in _active_bathrooms(hostel)}
    new_active = {bathroom["id"] for bathroom in _active_bathrooms(updated_preview)}
    active_count = _active_reservation_count(store, hostel, old_active - new_active)
    if active_count:
        raise ApiError(
            409,
            f"{active_count} active reservations remain today.",
            "active_reservations",
        )
    existing_floor_ids = {
        floor["id"] for floor in hostel["structure"].get("floors", [])
    }
    new_floors = [
        floor
        for floor in structure["floors"]
        if floor["id"] not in existing_floor_ids
    ]
    updated = {
        **hostel,
        "name": name,
        "structure": structure,
        "updatedAt": _server_time(),
    }
    operations = [{"item": updated, "expected_rev": hostel.get("rev", 0)}]
    operations.extend(_floor_counter_creates(hostel_id, {"floors": new_floors}))
    try:
        store.transact(operations)
    except StoreConflict as error:
        raise ApiError(409, "Someone else just updated this hostel. Refresh and retry.", "conflict") from error
    return {"hostel": _private_hostel(updated)}


def _publish_hostel(store, event, hostel_id):
    hostel = _hostel(store, hostel_id)
    _organizer_for_college(event, store, hostel["collegeId"])
    if hostel.get("archived"):
        raise ApiError(409, "An archived hostel cannot be published.", "archived")
    if not _active_bathrooms(hostel):
        raise ApiError(400, "Add at least one active bathroom before publishing.", "empty_hostel")
    updated = {**hostel, "published": True, "updatedAt": _server_time()}
    store.put(updated, expected_rev=hostel.get("rev", 0))
    return {"hostel": _private_hostel(updated)}


def _active_reservation_count(store, hostel, bathroom_ids):
    if not bathroom_ids:
        return 0
    college = _college(store, hostel["collegeId"])
    today = datetime.now(ZoneInfo(college["timeZone"])).date().isoformat()
    now = datetime.now(timezone.utc)
    count = 0
    for bathroom_id in bathroom_ids:
        day = store.get(f"BATH#{bathroom_id}", f"DAY#{today}")
        count += sum(
            1
            for slot in (day or {}).get("slots", [])
            if slot.get("status") in ("booked", "checked_in")
            and datetime.fromisoformat(slot["endAt"].replace("Z", "+00:00")) > now
        )
    return count


def _archive_hostel(store, event, hostel_id):
    hostel = _hostel(store, hostel_id)
    _organizer_for_college(event, store, hostel["collegeId"])
    active_count = _active_reservation_count(
        store, hostel, {bathroom["id"] for bathroom in _active_bathrooms(hostel)}
    )
    if active_count:
        raise ApiError(
            409,
            f"{active_count} active reservations remain today.",
            "active_reservations",
        )
    updated = {
        **hostel,
        "published": False,
        "archived": True,
        "updatedAt": _server_time(),
    }
    store.put(updated, expected_rev=hostel.get("rev", 0))
    return {"hostel": _private_hostel(updated)}


def _public_profile(profile):
    return {
        key: value
        for key, value in profile.items()
        if key not in {"pk", "sk", "tokenHash", "passwordHash", "rev"}
    }


def _onboarding_step(store, profile):
    college = store.get(f"COLLEGE#{profile['collegeId']}", "META")
    if not college:
        return "college"
    hostel = store.get(f"HOSTEL#{profile['hostelId']}", "META")
    if (
        not hostel
        or hostel.get("collegeId") != profile["collegeId"]
        or not hostel.get("published")
        or hostel.get("archived")
    ):
        return "hostel"
    floor = next(
        (
            candidate
            for candidate in (hostel.get("structure") or {}).get("floors", [])
            if candidate.get("id") == profile["floorId"]
            and not candidate.get("archived")
        ),
        None,
    )
    if not floor or not any(
        not area.get("archived")
        and any(not bathroom.get("archived") for bathroom in area.get("bathrooms", []))
        for area in floor.get("areas", [])
    ):
        return "floor"
    return None


def _user_location(store, profile):
    college = store.get(f"COLLEGE#{profile['collegeId']}", "META")
    hostel = store.get(f"HOSTEL#{profile['hostelId']}", "META")
    floor = next(
        (
            candidate
            for candidate in ((hostel or {}).get("structure") or {}).get("floors", [])
            if candidate.get("id") == profile["floorId"]
        ),
        None,
    )
    return {
        "college": _safe_college(
            college,
            len(_published_hostels(store, college["id"])),
        ) if college else None,
        "hostel": {
            "id": hostel["id"],
            "name": hostel["name"],
            "published": bool(hostel.get("published")),
            "archived": bool(hostel.get("archived")),
        } if hostel else None,
        "floor": {
            "id": floor["id"],
            "label": floor["label"],
            "archived": bool(floor.get("archived")),
        } if floor else None,
    }


def _slot_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _update_booking_history(slot, user_id, session_date, updates):
    history = slot.get("bookingHistory")
    if not isinstance(history, list):
        return
    for entry in reversed(history):
        if (
            isinstance(entry, dict)
            and entry.get("studentId") == user_id
            and entry.get("sessionDate") == session_date.isoformat()
            and entry.get("status") in ("booked", "checked_in")
        ):
            entry.update(updates)
            return


def _profile_counter_update(store, user_id, field, booked_hour=None):
    profile = store.get(f"USER#{user_id}", "PROFILE")
    if not profile:
        return None
    updated = {**profile, field: int(profile.get(field, 0)) + 1}
    if booked_hour is not None:
        histogram = list(profile.get("hourHistogram", [0] * 24))
        histogram[booked_hour] = int(histogram[booked_hour]) + 1
        updated["hourHistogram"] = histogram
    return updated


def _resolve_user_bathroom(store, profile, bathroom_id):
    college = _college(store, profile["collegeId"])
    hostel = _hostel(store, profile["hostelId"])
    if (
        hostel.get("collegeId") != profile["collegeId"]
        or not hostel.get("published")
        or hostel.get("archived")
    ):
        raise ApiError(403, "Your hostel is no longer available. Update your profile.", "profile_inactive")
    floor = next(
        (
            candidate
            for candidate in (hostel.get("structure") or {}).get("floors", [])
            if candidate.get("id") == profile["floorId"] and not candidate.get("archived")
        ),
        None,
    )
    bathroom = next(
        (
            bathroom
            for area in (floor or {}).get("areas", [])
            if not area.get("archived")
            for bathroom in area.get("bathrooms", [])
            if bathroom.get("id") == bathroom_id and not bathroom.get("archived")
        ),
        None,
    )
    if not bathroom:
        raise ApiError(403, "This bathroom is not available on your floor.", "forbidden")
    return college, hostel, bathroom


def _daily_quota_key(user_id, session_date):
    return f"USERDAY#{user_id}#{session_date.isoformat()}", "QUOTA"


def _quota_item(store, user_id, session_date):
    pk, sk = _daily_quota_key(user_id, session_date)
    return store.get(pk, sk) or {"pk": pk, "sk": sk, "used": 0}


def _expire_day(store, day_item, session_date, now, time_zone):
    changed = False
    quota_updates = {}
    profile_updates = {}

    def quota_for(user_id):
        if user_id not in quota_updates:
            quota_updates[user_id] = _quota_item(store, user_id, session_date)
        return quota_updates[user_id]

    def profile_for(user_id, field, hour=None):
        if user_id not in profile_updates:
            profile_updates[user_id] = store.get(f"USER#{user_id}", "PROFILE")
        profile = profile_updates[user_id]
        if profile:
            profile[field] = int(profile.get(field, 0)) + 1
            if hour is not None:
                histogram = list(profile.get("hourHistogram", [0] * 24))
                histogram[hour] = int(histogram[hour]) + 1
                profile["hourHistogram"] = histogram

    for slot in day_item["slots"]:
        if slot.get("status") == "checked_in" and now >= _slot_time(slot["endAt"]):
            slot["status"] = "completed"
            _update_booking_history(
                slot,
                slot.get("studentId"),
                session_date,
                {"status": "completed"},
            )
            changed = True
            continue
        if slot.get("status") != "booked" or not slot.get("checkInDeadline"):
            continue
        deadline = _slot_time(slot["checkInDeadline"])
        if now <= deadline:
            continue
        previous_owner = slot.get("studentId")
        if previous_owner:
            profile_for(previous_owner, "missed")
        _update_booking_history(
            slot,
            previous_owner,
            session_date,
            {
                "status": "missed",
                "missedAt": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            },
        )
        offer_deadline = deadline + timedelta(minutes=2)
        queue = slot.get("waitlist") or []
        promoted = False
        if now <= offer_deadline and now < _slot_time(slot["endAt"]):
            while queue:
                candidate = queue.pop(0)
                if not isinstance(candidate, dict):
                    continue
                candidate_id = candidate.get("studentId")
                if not candidate_id:
                    continue
                quota = quota_for(candidate_id)
                if int(quota.get("used", 0)) >= 2:
                    continue
                slot.update(
                    {
                        "status": "booked",
                        "bookingCode": candidate.get("bookingCode"),
                        "bookedAt": now.isoformat().replace("+00:00", "Z"),
                        "checkInDeadline": offer_deadline.isoformat().replace("+00:00", "Z"),
                        "studentId": candidate_id,
                        "checkInAt": None,
                        "waitlist": [],
                        "waitlistClosed": True,
                    }
                )
                quota["used"] = int(quota.get("used", 0)) + 1
                profile_for(
                    candidate_id,
                    "booked",
                    _slot_time(slot["startAt"]).astimezone(ZoneInfo(time_zone)).hour,
                )
                promoted = True
                changed = True
                break
        if promoted:
            continue
        slot.update(
            {
                "status": "missed",
                "checkInAt": None,
                "waitlist": [],
                "waitlistClosed": True,
            }
        )
        changed = True

    if not changed:
        return day_item
    operations = [
        {"item": day_item, "expected_rev": day_item.get("rev", 0)}
    ]
    operations.extend(
        {
            "item": quota,
            "expected_rev": quota.get("rev", 0),
        }
        for quota in quota_updates.values()
        if quota.get("used", 0) > 0
    )
    operations.extend(
        {"item": profile, "expected_rev": profile.get("rev", 0)}
        for profile in profile_updates.values()
        if profile
    )
    return store.transact(operations)[0]


def _load_bathroom_day(store, bathroom_id, session_date, time_zone):
    pk = f"BATH#{bathroom_id}"
    sk = f"DAY#{session_date.isoformat()}"
    for _ in range(3):
        item = store.get(pk, sk)
        if item is None:
            fresh = {
                "pk": pk,
                "sk": sk,
                "slots": generate_daily_slots(
                    session_date, bathroom_id, time_zone
                ),
                "ttl": int(time.time()) + 30 * 24 * 60 * 60,
            }
            try:
                item = store.put(fresh, expected_rev=0)
            except StoreConflict:
                continue
        try:
            return _expire_day(
                store,
                item,
                session_date,
                datetime.now(timezone.utc),
                time_zone,
            )
        except StoreConflict:
            continue
    raise ApiError(
        409,
        "Someone else just updated this session. Refreshing...",
        "conflict",
    )


def _public_slots(day_item, user_id):
    slots = []
    for slot in day_item["slots"]:
        visible = {
            key: value
            for key, value in slot.items()
            if key not in {"studentId", "bookingHistory", "waitlist"}
        }
        queue = slot.get("waitlist") or []
        visible["mine"] = slot.get("studentId") == user_id
        visible["waitlistCount"] = len(queue)
        visible["myWaitlistPosition"] = next(
            (
                index + 1
                for index, entry in enumerate(queue)
                if entry.get("studentId") == user_id
            ),
            None,
        )
        if not visible["mine"]:
            visible.pop("bookingCode", None)
            visible.pop("studentId", None)
        slots.append(visible)
    return slots


def _request_header(event, header_name):
    headers = event.get("headers") or {}
    return next(
        (
            value
            for key, value in headers.items()
            if isinstance(key, str) and key.casefold() == header_name.casefold()
        ),
        None,
    )


def _bathroom_slots_route(method, path, event, data, store):
    parts = path.split("/")
    if method == "GET" and len(parts) == 5 and parts[4] == "slots":
        bathroom_id = parts[3]
        principal = authenticated_principal(event, store)
        if principal["role"] != "user":
            raise ApiError(403, "This action is only available to users.", "forbidden")
        college, _, _ = _resolve_user_bathroom(store, principal["item"], bathroom_id)
        today = datetime.now(ZoneInfo(college["timeZone"])).date()
        requested = _query(event).get("date", today.isoformat())
        try:
            requested_date = datetime.strptime(requested, "%Y-%m-%d").date()
        except (TypeError, ValueError) as error:
            raise ApiError(400, "The date must use YYYY-MM-DD.", "invalid_date") from error
        if requested_date != today:
            raise ApiError(400, "Bookings are available for today only.", "date_not_today")
        day = _load_bathroom_day(
            store, bathroom_id, requested_date, college["timeZone"]
        )
        etag = f'"{day.get("rev", 0)}"'
        if _request_header(event, "If-None-Match") == etag:
            return {"_notModified": True, "_etag": etag}
        return {
            "slots": _public_slots(day, principal["id"]),
            "rev": day.get("rev", 0),
            "_etag": etag,
        }
    if method != "POST" or len(parts) != 7 or parts[4] != "slots":
        return None

    bathroom_id, slot_id, action = parts[3], parts[5], parts[6]
    principal = authenticated_principal(event, store)
    if principal["role"] != "user":
        raise ApiError(403, "This action is only available to users.", "forbidden")
    college, _, _ = _resolve_user_bathroom(store, principal["item"], bathroom_id)
    session_date = datetime.now(ZoneInfo(college["timeZone"])).date()
    return _perform_slot_action(
        store,
        principal["item"],
        bathroom_id,
        slot_id,
        action,
        data,
        session_date,
        college["timeZone"],
    )


def _perform_slot_action(
    store, profile, bathroom_id, slot_id, action, data, session_date, time_zone
):
    if action not in {"book", "waitlist", "check-in", "cancel"}:
        raise ApiError(404, "Unknown session action.", "not_found")
    now = datetime.now(timezone.utc)
    user_id = profile["id"]
    for _ in range(3):
        day = _load_bathroom_day(store, bathroom_id, session_date, time_zone)
        slot = next((item for item in day["slots"] if item.get("id") == slot_id), None)
        if slot is None:
            raise ApiError(404, "We couldn't find that session. Refresh and try again.", "not_found")

        if action == "book":
            if slot.get("status") == "booked" and slot.get("studentId") == user_id:
                message = "You already hold this session."
                return {
                    "slots": _public_slots(day, user_id),
                    "message": message,
                    "idempotent": True,
                }
            if slot.get("status") == "cleaning":
                raise ApiError(409, "That time is a cleaning break.", "cleaning_break")
            if slot.get("status") != "available":
                raise ApiError(409, "That session was just reserved. Please choose another.", "unavailable")
            start = _slot_time(slot["startAt"])
            end = _slot_time(slot["endAt"])
            if start <= now:
                raise ApiError(409, "That session has already started. Choose a future time.", "session_started")
            quota = _quota_item(store, user_id, session_date)
            if int(quota.get("used", 0)) >= 2:
                raise ApiError(409, "You have reached the limit of two sessions for this day.", "daily_limit")
            gap = int(os.getenv("THERMOSYNC_REHEATING_GAP_MINUTES", "2"))
            for other in day["slots"]:
                if other["id"] == slot_id or other.get("status") not in ("booked", "checked_in"):
                    continue
                other_start = _slot_time(other["startAt"])
                other_end = _slot_time(other["endAt"])
                if (
                    start < other_end + timedelta(minutes=gap)
                    and end + timedelta(minutes=gap) > other_start
                ):
                    raise ApiError(
                        409,
                        f"That time is too close to another reservation. Leave a {gap}-minute reheating gap before and after each session.",
                        "reheating_gap",
                    )
            pin = secrets.token_hex(3).upper()
            slot.update(
                {
                    "status": "booked",
                    "bookingCode": pin,
                    "bookedAt": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "checkInDeadline": (
                        start + timedelta(minutes=3)
                    ).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "studentId": user_id,
                    "checkInAt": None,
                    "waitlist": [],
                    "waitlistClosed": False,
                }
            )
            slot.setdefault("bookingHistory", []).append(
                {
                    "studentId": user_id,
                    "bookedAt": slot["bookedAt"],
                    "sessionDate": session_date.isoformat(),
                    "status": "booked",
                }
            )
            quota["used"] = int(quota.get("used", 0)) + 1
            user_update = _profile_counter_update(
                store,
                user_id,
                "booked",
                start.astimezone(ZoneInfo(time_zone)).hour,
            )
            operations = [
                {"item": day, "expected_rev": day.get("rev", 0)},
                {"item": quota, "expected_rev": quota.get("rev", 0)},
            ]
            if user_update:
                operations.append(
                    {
                        "item": user_update,
                        "expected_rev": user_update.get("rev", 0),
                    }
                )
            message = "Session reserved. Keep your check-in PIN handy."
        elif action == "waitlist":
            deadline = slot.get("checkInDeadline")
            if slot.get("status") != "booked" or slot.get("waitlistClosed") or not deadline:
                raise ApiError(409, "This session is no longer accepting waitlist requests.", "waitlist_closed")
            if now > _slot_time(deadline):
                raise ApiError(409, "The waitlist window for this session has closed.", "waitlist_closed")
            quota = _quota_item(store, user_id, session_date)
            if int(quota.get("used", 0)) >= 2:
                raise ApiError(409, "You have reached the limit of two sessions for this day.", "daily_limit")
            queue = slot.setdefault("waitlist", [])
            if slot.get("studentId") == user_id:
                raise ApiError(409, "You already hold this session.", "already_booked")
            if any(entry.get("studentId") == user_id for entry in queue):
                raise ApiError(409, "You are already on this session's waitlist.", "already_waitlisted")
            queue.append(
                {
                    "studentId": user_id,
                    "bookingCode": secrets.token_hex(3).upper(),
                    "joinedAt": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                }
            )
            slot["waitlistClosed"] = False
            operations = [{"item": day, "expected_rev": day.get("rev", 0)}]
            message = "You joined the waitlist."
        elif action == "check-in":
            if slot.get("status") != "booked":
                raise ApiError(409, "This reservation is no longer waiting for check-in.", "not_booked")
            if slot.get("studentId") != user_id:
                raise ApiError(403, "This reservation belongs to another resident.", "forbidden")
            if not isinstance(data.get("bookingCode"), str) or not hmac.compare_digest(
                slot.get("bookingCode", ""), data["bookingCode"]
            ):
                raise ApiError(403, "The check-in code doesn't match this reservation.", "invalid_pin")
            start = _slot_time(slot["startAt"])
            deadline = _slot_time(slot["checkInDeadline"])
            if now < start:
                raise ApiError(409, "Check-in is not available before the session starts.", "too_early")
            if now > deadline:
                raise ApiError(409, "The check-in window has passed; this session was released.", "checkin_expired")
            slot["status"] = "checked_in"
            slot["checkInAt"] = now.isoformat(timespec="milliseconds").replace("+00:00", "Z")
            slot["waitlist"] = []
            slot["waitlistClosed"] = True
            _update_booking_history(
                slot,
                user_id,
                session_date,
                {"status": "checked_in", "checkInAt": slot["checkInAt"]},
            )
            operations = [{"item": day, "expected_rev": day.get("rev", 0)}]
            user_update = _profile_counter_update(store, user_id, "checkedIn")
            if user_update:
                operations.append(
                    {
                        "item": user_update,
                        "expected_rev": user_update.get("rev", 0),
                    }
                )
            message = "You're checked in. Enjoy your session!"
        else:
            if slot.get("status") != "booked" or slot.get("studentId") != user_id:
                raise ApiError(409, "This reservation can't be cancelled.", "cannot_cancel")
            if not isinstance(data.get("bookingCode"), str) or not hmac.compare_digest(
                slot.get("bookingCode", ""), data["bookingCode"]
            ):
                raise ApiError(403, "The check-in code doesn't match this reservation.", "invalid_pin")
            if now >= _slot_time(slot["startAt"]):
                raise ApiError(409, "A session can't be cancelled once it has started.", "session_started")
            _update_booking_history(
                slot,
                user_id,
                session_date,
                {
                    "status": "cancelled",
                    "cancelledAt": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                },
            )
            owner_update = _profile_counter_update(store, user_id, "cancelled")
            queue = slot.get("waitlist") or []
            promoted = False
            quota = None
            promoted_profile = None
            while queue:
                candidate = queue.pop(0)
                candidate_id = candidate.get("studentId")
                if not candidate_id:
                    continue
                candidate_quota = _quota_item(store, candidate_id, session_date)
                if int(candidate_quota.get("used", 0)) >= 2:
                    continue
                quota = candidate_quota
                quota["used"] = int(quota.get("used", 0)) + 1
                promoted_profile = _profile_counter_update(
                    store,
                    candidate_id,
                    "booked",
                    _slot_time(slot["startAt"]).astimezone(ZoneInfo(time_zone)).hour,
                )
                slot.update(
                    {
                        "status": "booked",
                        "bookingCode": candidate.get("bookingCode"),
                        "bookedAt": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                        "checkInDeadline": (
                            max(now, _slot_time(slot["startAt"]))
                            + timedelta(minutes=2)
                        ).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                        "studentId": candidate_id,
                        "checkInAt": None,
                        "waitlist": [],
                        "waitlistClosed": True,
                    }
                )
                slot.setdefault("bookingHistory", []).append(
                    {
                        "studentId": candidate_id,
                        "bookedAt": slot["bookedAt"],
                        "sessionDate": session_date.isoformat(),
                        "status": "booked",
                    }
                )
                promoted = True
                break
            if not promoted:
                slot.update(
                    {
                        "status": "available",
                        "bookingCode": None,
                        "bookedAt": None,
                        "checkInDeadline": None,
                        "studentId": None,
                        "checkInAt": None,
                        "waitlist": [],
                        "waitlistClosed": True,
                    }
                )
            operations = [{"item": day, "expected_rev": day.get("rev", 0)}]
            if quota:
                operations.append(
                    {"item": quota, "expected_rev": quota.get("rev", 0)}
                )
            for updated_profile in (owner_update, promoted_profile):
                if updated_profile:
                    operations.append(
                        {
                            "item": updated_profile,
                            "expected_rev": updated_profile.get("rev", 0),
                        }
                    )
            message = (
                "Reservation cancelled. The first waitlisted resident has been offered the session."
                if promoted
                else "Reservation cancelled. The session is available again."
            )

        try:
            updated_items = store.transact(operations)
            day = updated_items[0]
            return {
                "slots": _public_slots(day, user_id),
                "message": message,
            }
        except StoreConflict:
            continue
    raise ApiError(
        409,
        "Someone else just updated this session. Refreshing...",
        "conflict",
    )


def _bathroom_records(hostel, floor_id=None, area_id=None):
    records = []
    for floor in (hostel.get("structure") or {}).get("floors", []):
        if floor.get("archived") or (floor_id and floor["id"] != floor_id):
            continue
        for area in floor.get("areas", []):
            if area.get("archived") or (area_id and area["id"] != area_id):
                continue
            for bathroom in area.get("bathrooms", []):
                if not bathroom.get("archived"):
                    records.append(
                        {
                            "bathroom": bathroom,
                            "hostelId": hostel["id"],
                            "hostelName": hostel["name"],
                            "floorId": floor["id"],
                            "floorLabel": floor["label"],
                            "areaId": area["id"],
                            "areaName": area["name"],
                        }
                    )
    return records


def _area_analytics(store, hostel, records, today, range_name):
    college = _college(store, hostel["collegeId"])
    zone = ZoneInfo(college["timeZone"])
    day_count = 1 if range_name == "today" else 7
    dates = [today - timedelta(days=offset) for offset in range(day_count)]
    historical_keys = [
        {
            "pk": f"BATH#{record['bathroom']['id']}",
            "sk": f"DAY#{session_date.isoformat()}",
        }
        for record in records
        for session_date in dates
        if session_date != today
    ]
    historical_days = {
        (item["pk"], item["sk"]): item
        for item in store.batch_get(historical_keys)
    }
    now = datetime.now(timezone.utc)
    bathroom_results = []
    total_sessions = 0
    reserved_sessions = 0
    waiting_count = 0
    missed_count = 0
    demand = [0] * 24
    for record in records:
        bathroom = record["bathroom"]
        bathroom_total = 0
        bathroom_reserved = 0
        bathroom_open = 0
        for session_date in dates:
            if session_date == today:
                day = _load_bathroom_day(
                    store, bathroom["id"], session_date, college["timeZone"]
                )
            else:
                day = historical_days.get(
                    (
                        f"BATH#{bathroom['id']}",
                        f"DAY#{session_date.isoformat()}",
                    )
                ) or {
                    "slots": generate_daily_slots(
                        session_date, bathroom["id"], college["timeZone"]
                    )
                }
            for slot in day["slots"]:
                if slot["status"] != "cleaning":
                    bathroom_total += 1
                    total_sessions += 1
                if slot["status"] in ("booked", "checked_in", "completed", "missed"):
                    bathroom_reserved += 1
                    reserved_sessions += 1
                if slot["status"] == "missed":
                    missed_count += 1
                waiting_count += len(slot.get("waitlist") or [])
                if (
                    session_date == today
                    and slot["status"] == "available"
                    and _slot_time(slot["startAt"]) > now
                ):
                    bathroom_open += 1
                for entry in slot.get("bookingHistory") or []:
                    if entry.get("status") in (
                        "booked",
                        "checked_in",
                        "completed",
                        "missed",
                        "cancelled",
                    ):
                        hour = _slot_time(slot["startAt"]).astimezone(zone).hour
                        demand[hour] += 1
        bathroom_results.append(
            {
                "bathroomId": bathroom["id"],
                "label": bathroom["label"],
                "hostelId": record["hostelId"],
                "hostelName": record["hostelName"],
                "floorId": record["floorId"],
                "floorLabel": record["floorLabel"],
                "areaId": record["areaId"],
                "areaName": record["areaName"],
                "openSessions": bathroom_open,
                "totalSessions": bathroom_total,
                "reservedSessions": bathroom_reserved,
            }
        )
    busiest = max(range(24), key=lambda hour: demand[hour]) if any(demand) else None
    quietest = min(range(24), key=lambda hour: demand[hour]) if demand else None
    return {
        "range": range_name,
        "openSessions": sum(item["openSessions"] for item in bathroom_results),
        "utilizationPercent": round(100 * reserved_sessions / total_sessions)
        if total_sessions
        else 0,
        "waitlisted": waiting_count,
        "noShowRatePercent": round(100 * missed_count / reserved_sessions)
        if reserved_sessions
        else 0,
        "demandByHour": [
            {"hour": hour, "bookings": count} for hour, count in enumerate(demand)
        ],
        "busiestHour": busiest,
        "quietestHour": quietest,
        "bathrooms": bathroom_results,
        "rules": {
            "sessionMinutes": 20,
            "reheatingGapMinutes": int(
                os.getenv("THERMOSYNC_REHEATING_GAP_MINUTES", "2")
            ),
            "dailyBookingLimit": 2,
            "checkInGraceMinutes": 3,
            "waitlistOfferMinutes": 2,
            "quietHours": "1:00 AM–5:00 AM",
        },
    }


def _user_stats(store, profile):
    hostel = _hostel(store, profile["hostelId"])
    college = _college(store, profile["collegeId"])
    zone = ZoneInfo(college["timeZone"])
    today = datetime.now(zone).date()
    yesterday = today - timedelta(days=1)
    quota = _quota_item(store, profile["id"], today)
    records = _bathroom_records(hostel, floor_id=profile["floorId"])
    owned = []
    for record in records:
        day = _load_bathroom_day(
            store, record["bathroom"]["id"], today, college["timeZone"]
        )
        owned.extend(
            {
                "startAt": slot["startAt"],
                "endAt": slot["endAt"],
                "bathroomId": record["bathroom"]["id"],
                "areaName": record["areaName"],
                "status": slot["status"],
            }
            for slot in day["slots"]
            if slot.get("studentId") == profile["id"]
            and slot.get("status") in ("booked", "checked_in")
        )
    now = datetime.now(timezone.utc)
    next_session = next(
        iter(
            sorted(
                (slot for slot in owned if _slot_time(slot["endAt"]) > now),
                key=lambda slot: _slot_time(slot["startAt"]),
            )
        ),
        None,
    )
    yesterday_keys = [
        {
            "pk": f"BATH#{record['bathroom']['id']}",
            "sk": f"DAY#{yesterday.isoformat()}",
        }
        for record in records
    ]
    yesterday_activity = {
        "booked": 0,
        "attended": 0,
        "missed": 0,
        "cancelled": 0,
    }
    for day in store.batch_get(yesterday_keys):
        for slot in day.get("slots", []):
            for entry in slot.get("bookingHistory") or []:
                if (
                    entry.get("studentId") != profile["id"]
                    or entry.get("sessionDate") != yesterday.isoformat()
                ):
                    continue
                status = entry.get("status")
                if status in ("booked", "checked_in", "completed", "missed", "cancelled"):
                    yesterday_activity["booked"] += 1
                if status in ("checked_in", "completed"):
                    yesterday_activity["attended"] += 1
                if status in ("missed", "cancelled"):
                    yesterday_activity[status] += 1
    checked_in = int(profile.get("checkedIn", 0))
    missed = int(profile.get("missed", 0))
    histogram = profile.get("hourHistogram", [0] * 24)
    favorite_hour = max(range(24), key=lambda hour: histogram[hour]) if any(histogram) else None
    return {
        "quotaUsedToday": int(quota.get("used", 0)),
        "quotaRemainingToday": max(0, 2 - int(quota.get("used", 0))),
        "nextSession": next_session,
        "booked": int(profile.get("booked", 0)),
        "cancelled": int(profile.get("cancelled", 0)),
        "checkedIn": checked_in,
        "missed": missed,
        "checkInRatePercent": round(100 * checked_in / (checked_in + missed))
        if checked_in + missed
        else 0,
        "favoriteHour": favorite_hour,
        "hourHistogram": histogram,
        "yesterdayActivity": {
            **yesterday_activity,
            "total": yesterday_activity["booked"],
        },
    }


def _demo_college(store):
    normalized = normalized_name("Demo University")
    city = normalized_name("ThermoSync Demo")
    for reference in store.query("COLLEGE_INDEX"):
        college = store.get(f"COLLEGE#{reference['collegeId']}", "META")
        if (
            college
            and college.get("normalizedName") == normalized
            and college.get("normalizedCity", "") == city
        ):
            return college
    return None


def _demo_bootstrap(store):
    if os.getenv("THERMOSYNC_DEMO_TOOLS", "false").strip().lower() not in (
        "1",
        "true",
        "yes",
    ):
        raise ApiError(403, "Demo tools are disabled on this deployment.", "demo_disabled")

    demo_email = "demo@thermosync.local"
    demo_password = os.getenv("THERMOSYNC_DEMO_PASSWORD", "ThermoSyncDemo2026!")
    email_pk = f"ORG_EMAIL#{hashlib.sha256(demo_email.encode('utf-8')).hexdigest()}"
    email_index = store.get(email_pk, "ACCOUNT")
    college = _demo_college(store)
    if email_index:
        account = store.get(f"ORG#{email_index['organizerId']}", "ACCOUNT")
        if not account or (college and account.get("collegeId") != college["id"]):
            raise ApiError(409, "The reserved demo organizer account is inconsistent.", "demo_conflict")
        college = _college(store, account["collegeId"])
        if (
            normalized_name(college.get("name")) != normalized_name("Demo University")
            or normalized_name(college.get("city")) != normalized_name("ThermoSync Demo")
        ):
            raise ApiError(409, "The reserved demo organizer account is inconsistent.", "demo_conflict")
        account["passwordHash"] = password_digest(demo_password)
        store.put(account, expected_rev=account.get("rev", 0))
    else:
        signup = {
            "email": demo_email,
            "password": demo_password,
            "collegeName": "Demo University",
            "city": "ThermoSync Demo",
            "timeZone": "UTC",
        }
        if college:
            signup["inviteCode"] = college["inviteCode"]
        created = _create_organizer(store, signup)
        college = _college(store, created["college"]["id"])

    hostels = _hostels_for_college(store, college["id"])
    demo_hostel = next((item for item in hostels if item["name"] == "Block A"), None)
    if not demo_hostel:
        if len(hostels) >= 30:
            raise ApiError(409, "The demo college has reached its hostel limit.", "demo_conflict")
        floors = []
        for floor_index, label in enumerate(("Ground", "1st floor", "2nd floor")):
            areas = []
            for area_index in range(2):
                areas.append(
                    {
                        "id": _new_structure_id("ba"),
                        "name": f"Bath Area {chr(65 + area_index)}",
                        "archived": False,
                        "bathrooms": [
                            {
                                "id": _new_structure_id("bath"),
                                "label": f"Bathroom {bathroom_index + 1}",
                                "archived": False,
                            }
                            for bathroom_index in range(3)
                        ],
                    }
                )
            floors.append(
                {
                    "id": _new_structure_id("fl"),
                    "label": label,
                    "archived": False,
                    "areas": areas,
                }
            )
        structure = {"floors": floors}
        hostel_id = f"h_{secrets.token_hex(6)}"
        demo_hostel = {
            "pk": f"HOSTEL#{hostel_id}",
            "sk": "META",
            "id": hostel_id,
            "collegeId": college["id"],
            "name": "Block A",
            "published": True,
            "archived": False,
            "structure": structure,
            "userCount": 0,
            "createdAt": _server_time(),
            "updatedAt": _server_time(),
        }
        updated_college = {**college, "hostelCount": int(college.get("hostelCount", 0)) + 1}
        operations = [
            {"item": demo_hostel, "expected_rev": 0},
            {
                "item": {
                    "pk": f"HOSTELS#{college['id']}",
                    "sk": f"HOSTEL#{hostel_id}",
                    "hostelId": hostel_id,
                },
                "expected_rev": 0,
            },
            {"item": updated_college, "expected_rev": college.get("rev", 0)},
            *_floor_counter_creates(hostel_id, structure),
        ]
        try:
            store.transact(operations)
        except StoreConflict as error:
            raise ApiError(409, "The demo workspace was created concurrently. Retry.", "conflict") from error
        college = updated_college
    return {
        "collegeId": college["id"],
        "hostelId": demo_hostel["id"],
        "bathroomCount": len(_active_bathrooms(demo_hostel)),
        "organizerEmail": demo_email,
        "message": "Demo University is ready with Block A, three floors, and 18 bathrooms.",
    }


def _demo_hostel_records(store):
    college = _demo_college(store)
    if not college:
        raise ApiError(409, "Run demo bootstrap before using the demo tools.", "demo_not_ready")
    hostels = _hostels_for_college(store, college["id"])
    return college, [
        (hostel, record)
        for hostel in hostels
        if hostel.get("published") and not hostel.get("archived")
        for record in _bathroom_records(hostel)
    ]


def _demo_seed(store):
    college, hostels = _demo_hostel_records(store)
    now = datetime.now(timezone.utc)
    session_date = datetime.now(ZoneInfo(college["timeZone"])).date()
    seeded = 0
    for _, record in hostels:
        if seeded >= 12:
            break
        bathroom_id = record["bathroom"]["id"]
        day = _load_bathroom_day(store, bathroom_id, session_date, college["timeZone"])
        candidates = [
            slot
            for slot in day["slots"]
            if slot.get("status") == "available" and _slot_time(slot["startAt"]) > now
        ]
        for slot in candidates[::4][:1]:
            user_id = f"demo-student-{seeded + 1}"
            booking_code = secrets.token_hex(3).upper()
            slot.update(
                {
                    "status": "booked",
                    "studentId": user_id,
                    "bookingCode": booking_code,
                    "bookedAt": _server_time(),
                    "checkInDeadline": (
                        _slot_time(slot["startAt"]) + timedelta(minutes=3)
                    ).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "waitlist": [],
                    "waitlistClosed": False,
                }
            )
            slot.setdefault("bookingHistory", []).append(
                {
                    "studentId": user_id,
                    "bookedAt": slot["bookedAt"],
                    "sessionDate": session_date.isoformat(),
                    "status": "booked",
                }
            )
            store.put(day, expected_rev=day.get("rev", 0))
            seeded += 1
            if seeded >= 12:
                break
    return {"seeded": seeded, "message": f"Added {seeded} synthetic demo reservations."}


def _demo_reset(store):
    college, hostels = _demo_hostel_records(store)
    reset_days = 0
    for _, record in hostels:
        bathroom_id = record["bathroom"]["id"]
        for day in store.query(f"BATH#{bathroom_id}", "DAY#"):
            try:
                session_date = datetime.strptime(day["sk"][4:], "%Y-%m-%d").date()
            except (KeyError, ValueError):
                continue
            updated = {
                **day,
                "slots": generate_daily_slots(
                    session_date, bathroom_id, college["timeZone"]
                ),
                "ttl": int(time.time()) + 30 * 24 * 60 * 60,
            }
            store.put(updated, expected_rev=day.get("rev", 0))
            reset_days += 1
    return {"resetDays": reset_days, "message": "Demo reservations and waitlists were reset."}


def _user_reservations(store, profile):
    hostel = _hostel(store, profile["hostelId"])
    college = _college(store, profile["collegeId"])
    today = datetime.now(ZoneInfo(college["timeZone"])).date()
    reservations = []
    for record in _bathroom_records(hostel, floor_id=profile["floorId"]):
        day = _load_bathroom_day(
            store, record["bathroom"]["id"], today, college["timeZone"]
        )
        for slot in _public_slots(day, profile["id"]):
            if not slot["mine"] and not slot["myWaitlistPosition"]:
                continue
            reservations.append(
                {
                    **slot,
                    "areaId": record["areaId"],
                    "areaName": record["areaName"],
                    "bathroomId": record["bathroom"]["id"],
                    "bathroomLabel": record["bathroom"]["label"],
                    "floorId": profile["floorId"],
                    "floorLabel": record["floorLabel"],
                }
            )
    reservations.sort(key=lambda slot: _slot_time(slot["startAt"]))
    return {"reservations": reservations}


def _dispatch(method, path, event, data, store):
    if path.startswith("/api/bathrooms/"):
        result = _bathroom_slots_route(method, path, event, data, store)
        if result is not None:
            return result
    if method == "GET" and path == "/api/status":
        colleges = store.query("COLLEGE_INDEX")
        demo_college = _demo_college(store)
        demo_enabled = os.getenv("THERMOSYNC_DEMO_TOOLS", "false").strip().lower() in (
            "1",
            "true",
            "yes",
        )
        ready = any(_published_hostels(store, item["collegeId"]) for item in colleges)
        return {
            "ready": ready,
            "collegeCount": len(colleges),
            "demoTools": demo_enabled,
            "demoCollegeId": demo_college["id"] if demo_enabled and demo_college else None,
            "version": "3.0.0",
        }
    if path == "/api/demo/bootstrap" and method == "POST":
        return _demo_bootstrap(store)
    if path in ("/api/demo/seed", "/api/demo/reset") and method == "POST":
        principal = authenticated_principal(event, store)
        demo_college = _demo_college(store)
        if (
            principal["role"] != "user"
            or not demo_college
            or principal["item"].get("collegeId") != demo_college["id"]
        ):
            raise ApiError(403, "Demo tools are only available to Demo University residents.", "forbidden")
        if path.endswith("/seed"):
            return _demo_seed(store)
        return _demo_reset(store)
    if method == "GET" and path == "/api/colleges":
        query = _query(event).get("q", "")
        normalized_query = normalized_name(query)
        if len(normalized_query) < 2:
            return {"colleges": []}
        results = []
        for reference in store.query("COLLEGE_INDEX"):
            college = store.get(f"COLLEGE#{reference['collegeId']}", "META")
            if not college:
                continue
            hostels = _published_hostels(store, college["id"])
            if not hostels:
                continue
            if normalized_query in college["normalizedName"] or any(
                word.startswith(normalized_query)
                for word in college["normalizedName"].split()
            ):
                results.append(_safe_college(college, len(hostels)))
        return {"colleges": results[:8]}
    if method == "GET" and path.startswith("/api/colleges/") and path.endswith("/hostels"):
        college_id = path.split("/")[3]
        college = _college(store, college_id)
        return {"hostels": [_public_hostel(hostel) for hostel in _published_hostels(store, college["id"])]}
    if method == "GET" and path.startswith("/api/hostels/") and path.endswith("/structure"):
        hostel_id = path.split("/")[3]
        hostel = _hostel(store, hostel_id)
        if not hostel.get("published") or hostel.get("archived"):
            raise ApiError(404, "We couldn't find that published hostel.", "not_found")
        return {
            "hostel": _public_hostel(hostel),
            "structure": _public_structure(hostel),
            "timeZone": _college(store, hostel["collegeId"])["timeZone"],
        }
    if method == "GET" and path.startswith("/api/hostels/") and path.endswith("/availability"):
        parts = path.split("/")
        if len(parts) != 5:
            raise ApiError(404, "Unknown availability route.", "not_found")
        principal = authenticated_principal(event, store)
        if principal["role"] != "user":
            raise ApiError(403, "This action is only available to users.", "forbidden")
        profile = principal["item"]
        hostel = _hostel(store, parts[3])
        if hostel["id"] != profile["hostelId"] or hostel["collegeId"] != profile["collegeId"]:
            raise ApiError(403, "You cannot view another hostel's availability.", "forbidden")
        query = _query(event)
        floor_id = query.get("floorId", profile["floorId"])
        floor = next(
            (
                floor
                for floor in (hostel.get("structure") or {}).get("floors", [])
                if floor.get("id") == floor_id and not floor.get("archived")
            ),
            None,
        )
        if not floor:
            raise ApiError(404, "We couldn't find that floor.", "not_found")
        college = _college(store, profile["collegeId"])
        now = datetime.now(timezone.utc)
        today = datetime.now(ZoneInfo(college["timeZone"])).date()
        bathrooms = []
        for record in _bathroom_records(hostel, floor_id=floor_id):
            bathroom = record["bathroom"]
            day = _load_bathroom_day(
                store, bathroom["id"], today, college["timeZone"]
            )
            upcoming = [
                slot for slot in day["slots"]
                if slot["status"] == "available" and _slot_time(slot["startAt"]) > now
            ]
            future_sessions = [
                slot for slot in day["slots"]
                if _slot_time(slot["startAt"]) > now
            ]
            current = next(
                (
                    slot
                    for slot in day["slots"]
                    if _slot_time(slot["startAt"]) <= now < _slot_time(slot["endAt"])
                ),
                None,
            )
            state = "idle"
            if current:
                state = {
                    "cleaning": "cleaning",
                    "checked_in": "in_use",
                    "booked": "held",
                    "available": "running",
                }.get(current["status"], current["status"])
            elif future_sessions:
                state = "available" if upcoming else "fully_booked"
            else:
                state = "closed"
            bathrooms.append(
                {
                    "bathroomId": bathroom["id"],
                    "label": bathroom["label"],
                    "areaId": record["areaId"],
                    "areaName": record["areaName"],
                    "state": state,
                    "openSessionCount": len(upcoming),
                    "nextOpenTime": upcoming[0]["startAt"] if upcoming else None,
                }
            )
        return {"bathrooms": bathrooms}
    if method == "GET" and path.startswith("/api/areas/") and path.endswith("/insights"):
        parts = path.split("/")
        if len(parts) != 5:
            raise ApiError(404, "Unknown insights route.", "not_found")
        principal = authenticated_principal(event, store)
        if principal["role"] != "user":
            raise ApiError(403, "This action is only available to users.", "forbidden")
        profile = principal["item"]
        hostel = _hostel(store, profile["hostelId"])
        query = _query(event)
        scope = query.get("scope", "area")
        if scope == "floor":
            floor_id = parts[3]
            floor_exists = any(
                floor.get("id") == floor_id and not floor.get("archived")
                for floor in (hostel.get("structure") or {}).get("floors", [])
            )
            records = _bathroom_records(hostel, floor_id=floor_id)
            if not floor_exists or not records:
                raise ApiError(404, "We couldn't find that floor.", "not_found")
        elif scope == "area":
            records = _bathroom_records(hostel, area_id=parts[3])
            if not records:
                raise ApiError(404, "We couldn't find that bath area.", "not_found")
        else:
            raise ApiError(400, "Scope must be area or floor.", "invalid_scope")
        college = _college(store, profile["collegeId"])
        today = datetime.now(ZoneInfo(college["timeZone"])).date()
        range_name = query.get("range", "today")
        if range_name not in ("today", "7d"):
            raise ApiError(400, "Range must be today or 7d.", "invalid_range")
        return {
            "areaId": parts[3],
            "insights": _area_analytics(
                store, hostel, records, today, range_name
            ),
        }
    if method == "POST" and path == "/api/org/signup":
        return _create_organizer(store, data)
    if method == "POST" and path == "/api/org/login":
        return _login_organizer(store, data)
    if path == "/api/org/hostels" and method == "GET":
        principal = _org_principal(event, store)
        hostels = _hostels_for_college(store, principal["item"]["collegeId"])
        return {"hostels": [_private_hostel(hostel) for hostel in hostels]}
    if path == "/api/org/hostels" and method == "POST":
        return _new_hostel(store, event, data)
    if path.startswith("/api/org/hostels/"):
        parts = path.split("/")
        if len(parts) == 5 and method == "PUT":
            return _update_hostel(store, event, parts[4], data)
        if len(parts) == 6 and method == "POST" and parts[5] == "publish":
            return _publish_hostel(store, event, parts[4])
        if len(parts) == 6 and method == "POST" and parts[5] == "archive":
            return _archive_hostel(store, event, parts[4])
    if method == "GET" and path == "/api/org/me":
        principal = _org_principal(event, store)
        account = principal["item"]
        college = _college(store, account["collegeId"])
        return {
            "organizer": {
                "id": account["id"],
                "email": account["email"],
                "collegeId": account["collegeId"],
            },
            "college": _public_profile(college),
        }
    if method == "GET" and path == "/api/org/overview":
        principal = _org_principal(event, store)
        college = _college(store, principal["item"]["collegeId"])
        query = _query(event)
        range_name = query.get("range", "today")
        if range_name not in ("today", "7d"):
            raise ApiError(400, "Range must be today or 7d.", "invalid_range")
        hostels = _hostels_for_college(store, college["id"])
        hostel_id = query.get("hostelId")
        if hostel_id:
            hostels = [hostel for hostel in hostels if hostel["id"] == hostel_id]
            if not hostels:
                raise ApiError(404, "We couldn't find that hostel.", "not_found")
        floor_id = query.get("floorId")
        area_id = query.get("areaId")
        records = [
            record
            for hostel in hostels
            for record in _bathroom_records(hostel, floor_id, area_id)
        ]
        today = datetime.now(ZoneInfo(college["timeZone"])).date()
        analytics = _area_analytics(
            store,
            hostels[0] if hostels else {"collegeId": college["id"]},
            records,
            today,
            range_name,
        ) if hostels else {
            "range": range_name,
            "openSessions": 0,
            "utilizationPercent": 0,
            "waitlisted": 0,
            "noShowRatePercent": 0,
            "demandByHour": [{"hour": hour, "bookings": 0} for hour in range(24)],
            "busiestHour": None,
            "quietestHour": None,
            "bathrooms": [],
        }
        counts = {}
        user_refs = store.query(f"USERS#{college['id']}", "USER#")
        for user_ref in user_refs:
            key = (user_ref.get("hostelId"), user_ref.get("floorId"))
            counts[key] = counts.get(key, 0) + 1
        week_ago = datetime.now(timezone.utc) - timedelta(days=7)
        new_users_this_week = 0
        for user_ref in user_refs:
            created_at = user_ref.get("createdAt")
            if not isinstance(created_at, str):
                continue
            try:
                if _slot_time(created_at) >= week_ago:
                    new_users_this_week += 1
            except ValueError:
                continue
        analytics["userBreakdown"] = [
            {"hostelId": hostel_key, "floorId": floor_key, "users": count}
            for (hostel_key, floor_key), count in sorted(counts.items())
        ]
        analytics["totalUsers"] = int(college.get("users", 0))
        analytics["newUsersThisWeek"] = new_users_this_week
        analytics["collegeId"] = college["id"]
        return analytics
    if method == "POST" and path == "/api/users":
        return _create_user(store, data)
    if path == "/api/me/stats" and method == "GET":
        principal = authenticated_principal(event, store)
        if principal["role"] != "user":
            raise ApiError(403, "This action is only available to users.", "forbidden")
        return {"stats": _user_stats(store, principal["item"])}
    if path == "/api/me/reservations" and method == "GET":
        principal = authenticated_principal(event, store)
        if principal["role"] != "user":
            raise ApiError(403, "This action is only available to users.", "forbidden")
        return _user_reservations(store, principal["item"])
    if path == "/api/me" and method in ("GET", "PUT"):
        principal = authenticated_principal(event, store)
        if principal["role"] != "user":
            raise ApiError(403, "This action is only available to users.", "forbidden")
        profile = principal["item"]
        if method == "PUT":
            return _update_user_profile(store, principal, data)
        profile["lastSeenAt"] = _server_time()
        store.put(profile, expected_rev=profile.get("rev", 0))
        onboarding_step = _onboarding_step(store, profile)
        return {
            "profile": _public_profile(profile),
            "onboardingRequired": onboarding_step is not None,
            "onboardingStep": onboarding_step,
            "location": _user_location(store, profile),
        }
    return None


def handler(event, store):
    method = (event.get("httpMethod") or "GET").upper()
    path = (event.get("path") or "").rstrip("/") or "/"
    if method == "OPTIONS":
        return _response(200, {})
    try:
        data = _body(event) if method in ("POST", "PUT", "PATCH") else {}
        payload = _dispatch(method, path, event, data, store)
        if payload is None:
            return None
        if payload.get("_notModified"):
            return {
                "statusCode": 304,
                "headers": {
                    "ETag": payload["_etag"],
                    "Access-Control-Allow-Origin": os.getenv(
                        "THERMOSYNC_ALLOWED_ORIGIN", "http://localhost:5173"
                    ),
                    "Access-Control-Allow-Headers": "Content-Type,Authorization,If-None-Match",
                },
                "body": "",
            }
        etag = payload.pop("_etag", None)
        response = _response(200, payload)
        if etag:
            response["headers"]["ETag"] = etag
        return response
    except ApiError as error:
        return _response(
            error.status_code,
            {"message": error.message, "code": error.code},
        )
    except IdentityError as error:
        return _response(
            error.status_code,
            {"message": error.message, "code": error.code},
        )
    except StoreConflict as error:
        return _response(
            409,
            {
                "message": "Someone else just updated this session. Refreshing...",
                "code": "conflict",
            },
        )
    except StoreError as error:
        return _response(
            500,
            {
                "message": "The API storage could not persist this change. Check DynamoDB Local or restart the local API.",
                "code": "storage_error",
            },
        )
    except Exception as error:
        message = str(error).strip() or "The API encountered an unexpected server error."
        return _response(
            500,
            {
                "message": f"Internal server error: {message}",
                "code": "internal_error",
            },
        )
