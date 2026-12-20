import json
import os
import random
import secrets
import threading
from datetime import datetime, timedelta

if __package__:
    from .store import create_store
    from .v3_api import handler as _v3_handler
else:
    from store import create_store
    from v3_api import handler as _v3_handler


VERSION = "3.0.0"
CHECK_IN_GRACE_MINUTES = 3
WAITLIST_CHECK_IN_MINUTES = 2
MAX_BOOKINGS_PER_DAY = 2
DEFAULT_REHEAT_GAP_MINUTES = 2
_STATE_LOCK = threading.RLock()
_SERVER_SLOTS = None
_TABLE = None
_API_STORE = None
_API_STORE_CONFIG = None
_ALLOWED_SLOT_STATUSES = {
    "available",
    "booked",
    "checked_in",
    "missed",
    "completed",
    "cleaning",
}


class ApiError(Exception):
    def __init__(self, status_code, message):
        self.status_code = status_code
        self.message = message


def _now():
    return datetime.now().astimezone()


def _reheat_gap_minutes():
    try:
        value = int(os.getenv("THERMOSYNC_REHEATING_GAP_MINUTES", DEFAULT_REHEAT_GAP_MINUTES))
        if value < 0:
            raise ValueError
        return value
    except (TypeError, ValueError):
        return DEFAULT_REHEAT_GAP_MINUTES


def _parse_time(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        raise ApiError(400, "A slot has an invalid time.")
    if parsed.tzinfo is None:
        raise ApiError(400, "Slot times must include a timezone.")
    return parsed


def _find_slot(slots, slot_id):
    if not isinstance(slot_id, str) or not slot_id.strip():
        raise ApiError(400, "A slot ID is required.")
    for slot in slots:
        if slot.get("id") == slot_id:
            return slot
    raise ApiError(404, "We couldn't find that session. Refresh and try again.")


def _expire_no_shows(slots, now):
    with _STATE_LOCK:
        changed = False
        for slot in slots:
            if slot.get("status") == "checked_in" and now >= _parse_time(slot.get("endAt")):
                slot["status"] = "completed"
                changed = True
                continue
            if slot.get("status") != "booked":
                continue
            deadline = slot.get("checkInDeadline")
            if not deadline or now <= _parse_time(deadline):
                continue

            offer_deadline = _parse_time(deadline) + timedelta(
                minutes=WAITLIST_CHECK_IN_MINUTES
            )
            if (
                now <= offer_deadline
                and now < _parse_time(slot.get("endAt"))
                and _promote_waitlist(slot, slots, now, offer_deadline)
            ):
                changed = True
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
        return changed


def _daily_booking_count(slots, student_id, slot_date):
    count = 0
    for slot in slots:
        history = slot.get("bookingHistory", [])
        matched_history = False
        if not isinstance(history, list):
            history = []
        for booking in history:
            if not isinstance(booking, dict):
                continue
            if booking.get("studentId") != student_id:
                continue
            booking_date = booking.get("sessionDate")
            if booking_date is None:
                booking_date = _parse_time(booking.get("bookedAt")).date().isoformat()
            if booking_date == slot_date.isoformat():
                count += 1
                matched_history = True
        if (
            not matched_history
            and slot.get("studentId") == student_id
            and slot.get("status") in ("booked", "checked_in")
            and _parse_time(slot.get("startAt")).date() == slot_date
        ):
            count += 1
    return count


def _record_booking(slot, student_id, now):
    history = slot.get("bookingHistory")
    if not isinstance(history, list):
        history = []
        slot["bookingHistory"] = history
    session_date = _parse_time(slot.get("startAt")).date().isoformat()
    history.append(
        {
            "studentId": student_id,
            "bookedAt": now.isoformat(),
            "sessionDate": session_date,
        }
    )


def _promote_waitlist(slot, slots, now, check_in_deadline):
    queue = slot.setdefault("waitlist", [])
    if not isinstance(queue, list):
        queue = []
        slot["waitlist"] = queue
    session_date = _parse_time(slot.get("startAt")).date()
    while queue:
        candidate = queue.pop(0)
        if not isinstance(candidate, dict):
            continue
        student_id = candidate.get("studentId")
        booking_code = candidate.get("bookingCode")
        if not student_id or not booking_code:
            continue
        if _daily_booking_count(slots, student_id, session_date) >= MAX_BOOKINGS_PER_DAY:
            continue

        slot.update(
            {
                "status": "booked",
                "bookingCode": booking_code,
                "bookedAt": now.isoformat(),
                "checkInDeadline": check_in_deadline.isoformat(),
                "studentId": student_id,
                "checkInAt": None,
                "waitlist": [],
                "waitlistClosed": True,
            }
        )
        _record_booking(slot, student_id, now)
        return True
    return False


def _waitlist(slots, slot_id, now, student_id):
    with _STATE_LOCK:
        if not isinstance(student_id, str) or not student_id.strip():
            raise ApiError(400, "A resident ID is required to join the waitlist.")
        slot = _find_slot(slots, slot_id)
        _validate_slot_request(slot, slot_id)
        if slot.get("status") != "booked" or slot.get("waitlistClosed"):
            raise ApiError(409, "This session is no longer accepting waitlist requests.")
        if now > _parse_time(slot.get("checkInDeadline")):
            _expire_no_shows(slots, now)
            raise ApiError(409, "The waitlist window for this session has closed.")

        session_date = _parse_time(slot.get("startAt")).date()
        if _daily_booking_count(slots, student_id, session_date) >= MAX_BOOKINGS_PER_DAY:
            raise ApiError(409, "You have reached the limit of two sessions for this day.")

        queue = slot.get("waitlist")
        if not isinstance(queue, list):
            queue = []
            slot["waitlist"] = queue
        if any(
            isinstance(entry, dict) and entry.get("studentId") == student_id
            for entry in queue
        ):
            raise ApiError(409, "You are already on this session's waitlist.")
        if slot.get("studentId") == student_id:
            raise ApiError(409, "You already hold this session.")
        queue.append(
            {
                "studentId": student_id,
                "bookingCode": secrets.token_hex(3).upper(),
                "joinedAt": now.isoformat(),
            }
        )
        slot["waitlistClosed"] = False
        return "You joined the waitlist. Your position is confirmed."


def _validate_slot_request(slot, slot_id):
    if not isinstance(slot_id, str) or not slot_id.strip():
        raise ApiError(400, "A slot ID is required.")
    if not isinstance(slot, dict):
        raise ApiError(400, "The requested slot is invalid.")
    if not isinstance(slot.get("bathroomId"), str) or not slot["bathroomId"].strip():
        raise ApiError(400, "A bathroom ID is required.")
    start = _parse_time(slot.get("startAt"))
    end = _parse_time(slot.get("endAt"))
    if end <= start:
        raise ApiError(400, "A slot end time must be after its start time.")
    status = slot.get("status")
    if status not in _ALLOWED_SLOT_STATUSES:
        raise ApiError(400, "A slot has an invalid status.")


def _validate_payload_slots(slots):
    if not isinstance(slots, list) or not slots:
        raise ApiError(400, "The request must include the current slot list.")

    seen_ids = set()
    for slot in slots:
        if not isinstance(slot, dict):
            raise ApiError(400, "The request contains an invalid slot.")
        slot_id = slot.get("id")
        if not isinstance(slot_id, str) or not slot_id.strip():
            raise ApiError(400, "Every slot must include a slot ID.")
        if slot_id in seen_ids:
            raise ApiError(400, "The request contains duplicate slot IDs.")
        seen_ids.add(slot_id)
        _validate_slot_request(slot, slot_id)


def _book(slots, slot_id, now, student_id=None, reheating_gap_minutes=None):
    with _STATE_LOCK:
        if not isinstance(student_id, str) or not student_id.strip():
            raise ApiError(400, "A resident ID is required to reserve a session.")
        slot = _find_slot(slots, slot_id)
        _validate_slot_request(slot, slot_id)
        if slot.get("status") != "available":
            raise ApiError(409, "That session was just reserved. Please choose another.")

        start = _parse_time(slot.get("startAt"))
        end = _parse_time(slot.get("endAt"))
        if start <= now:
            raise ApiError(409, "That session has already started. Choose a future time.")
        if end <= start:
            raise ApiError(400, "A slot end time must be after its start time.")

        bathroom_id = slot.get("bathroomId")
        session_date = start.date()
        if _daily_booking_count(slots, student_id, session_date) >= MAX_BOOKINGS_PER_DAY:
            raise ApiError(409, "You have reached the limit of two sessions for this day.")
        gap = (
            reheating_gap_minutes
            if reheating_gap_minutes is not None
            else _reheat_gap_minutes()
        )
        for other in slots:
            if other.get("id") == slot_id or other.get("bathroomId") != bathroom_id:
                continue
            if other.get("status") not in ("booked", "checked_in"):
                continue
            other_start = _parse_time(other.get("startAt"))
            other_end = _parse_time(other.get("endAt"))
            gap_delta = timedelta(minutes=gap)
            if start < other_end + gap_delta and end + gap_delta > other_start:
                raise ApiError(
                    409,
                    f"That time is too close to another reservation. Leave a {gap}-minute reheating gap before and after each session.",
                )

        booked_at = now.isoformat()
        deadline = start + timedelta(minutes=CHECK_IN_GRACE_MINUTES)
        slot.update(
            {
                "status": "booked",
                "bookingCode": secrets.token_hex(3).upper(),
                "bookedAt": booked_at,
                "checkInDeadline": deadline.isoformat(),
                "studentId": student_id,
                "checkInAt": None,
                "waitlist": [],
                "waitlistClosed": False,
            }
        )
        _record_booking(slot, student_id, now)
        return "Session reserved. Keep your check-in code handy."


def _check_in(slots, slot_id, booking_code, now, student_id=None):
    with _STATE_LOCK:
        slot = _find_slot(slots, slot_id)
        if slot.get("status") != "booked":
            raise ApiError(409, "This reservation is no longer waiting for check-in.")
        if not booking_code or slot.get("bookingCode") != booking_code:
            raise ApiError(403, "The check-in code doesn't match this reservation.")
        if student_id and slot.get("studentId") and slot["studentId"] != student_id:
            raise ApiError(403, "This reservation belongs to another student.")
        if now < _parse_time(slot.get("startAt")):
            raise ApiError(409, "Check-in is not available before the session starts.")
        if now > _parse_time(slot.get("checkInDeadline")):
            _expire_no_shows(slots, now)
            raise ApiError(409, "The check-in window has passed; this session was released.")
        slot["status"] = "checked_in"
        slot["waitlist"] = []
        slot["waitlistClosed"] = True
        if student_id:
            slot["studentId"] = student_id
        slot["checkInAt"] = now.isoformat()
        return "You're checked in. Enjoy your session!"


def _cancel(slots, slot_id, booking_code, now, student_id=None):
    with _STATE_LOCK:
        slot = _find_slot(slots, slot_id)
        if slot.get("status") != "booked" or slot.get("bookingCode") != booking_code:
            raise ApiError(409, "This reservation can't be cancelled.")
        if student_id and slot.get("studentId") and slot["studentId"] != student_id:
            raise ApiError(403, "This reservation belongs to another student.")
        if now >= _parse_time(slot.get("startAt")):
            raise ApiError(409, "A session can't be cancelled once it has started.")
        queue = slot.get("waitlist", [])
        if queue:
            offer_deadline = max(now, _parse_time(slot.get("startAt"))) + timedelta(
                minutes=WAITLIST_CHECK_IN_MINUTES
            )
            if _promote_waitlist(slot, slots, now, offer_deadline):
                return "Reservation cancelled. The first waitlisted resident has been offered the session."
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
        return "Reservation cancelled. The session is available again."


def _authenticated_student_id(event):
    try:
        authorizer = event["requestContext"]["authorizer"]
    except (KeyError, TypeError):
        return None

    claims = authorizer.get("jwt", {}).get("claims")
    if isinstance(claims, dict):
        student_id = claims.get("sub") or claims.get("cognito:username")
        if isinstance(student_id, str) and student_id.strip():
            return student_id

    claims = authorizer.get("claims")
    if isinstance(claims, dict):
        student_id = claims.get("sub") or claims.get("cognito:username")
        if isinstance(student_id, str) and student_id.strip():
            return student_id
    return None


def _server_slots(payload_slots):
    global _SERVER_SLOTS
    with _STATE_LOCK:
        if _SERVER_SLOTS is None:
            _SERVER_SLOTS = json.loads(json.dumps(payload_slots))
            for slot in _SERVER_SLOTS:
                slot.setdefault("waitlist", [])
                slot.setdefault("waitlistClosed", False)
                slot.setdefault("bookingHistory", [])
            return _SERVER_SLOTS

        current_by_id = {
            slot["id"]: slot
            for slot in _SERVER_SLOTS
            if isinstance(slot, dict) and isinstance(slot.get("id"), str)
        }
        for incoming in payload_slots:
            if incoming["id"] not in current_by_id:
                copied = json.loads(json.dumps(incoming))
                copied.setdefault("waitlist", [])
                copied.setdefault("waitlistClosed", False)
                copied.setdefault("bookingHistory", [])
                _SERVER_SLOTS.append(copied)
                current_by_id[copied["id"]] = copied

        canonical = []
        for slot in _SERVER_SLOTS:
            canonical.append(slot)
        return canonical


def _demo_tools_enabled():
    return os.getenv("THERMOSYNC_DEMO_TOOLS", "true").strip().lower() in ("1", "true", "yes")


def _table():
    """DynamoDB table when persistence is configured, otherwise None (in-memory)."""
    global _TABLE
    name = os.getenv("THERMOSYNC_TABLE", "").strip()
    if not name:
        return None
    if _TABLE is None:
        import boto3  # bundled with the Lambda Python runtime

        _TABLE = boto3.resource("dynamodb").Table(name)
    return _TABLE


def _load_state(table):
    """Load the shared schedule from DynamoDB and return its revision (0 if empty)."""
    global _SERVER_SLOTS
    item = table.get_item(
        Key={"pk": "state", "sk": "STATE"}, ConsistentRead=True
    ).get("Item")
    if not item:
        _SERVER_SLOTS = None
        return 0
    _SERVER_SLOTS = json.loads(item["slots"])
    return int(item["rev"])


def _save_state(table, slots, revision):
    try:
        table.put_item(
            Item={
                "pk": "state",
                "sk": "STATE",
                "rev": revision + 1,
                "slots": json.dumps(slots),
            },
            ConditionExpression="attribute_not_exists(pk) OR rev = :r",
            ExpressionAttributeValues={":r": revision},
        )
    except Exception as error:
        if "ConditionalCheckFailed" in type(error).__name__ or "ConditionalCheckFailed" in str(error):
            raise ApiError(409, "Someone else just updated the schedule. Refreshing...")
        raise


def _fresh_slot(slot):
    return {
        "id": slot["id"],
        "bathroomId": slot["bathroomId"],
        "startAt": slot["startAt"],
        "endAt": slot["endAt"],
        "status": "available",
        "bookingCode": None,
        "bookedAt": None,
        "checkInDeadline": None,
        "waitlist": [],
        "waitlistClosed": False,
        "bookingHistory": [],
    }


def _reset(slots):
    for slot in slots:
        fresh = _fresh_slot(slot)
        slot.clear()
        slot.update(fresh)
    return "Demo data cleared. Every session is available again."


def _seed(slots, now, count=10):
    """Reserve a spread of upcoming sessions for synthetic residents (demo only)."""
    pool = []
    for bathroom_id in sorted({slot.get("bathroomId") for slot in slots}):
        upcoming = sorted(
            (
                slot
                for slot in slots
                if slot.get("bathroomId") == bathroom_id
                and slot.get("status") == "available"
                and _parse_time(slot["startAt"]) > now
            ),
            key=lambda slot: _parse_time(slot["startAt"]),
        )
        pool.extend(upcoming[:14])
    random.shuffle(pool)
    booked = []
    for slot in pool:
        if len(booked) >= count:
            break
        try:
            _book(slots, slot["id"], now, f"demo-resident-{len(booked) // 2 + 1}")
        except ApiError:
            continue
        booked.append(slot)
    for index, slot in enumerate(booked[:3]):
        try:
            _waitlist(slots, slot["id"], now, f"demo-waiter-{index + 1}")
        except ApiError:
            pass
    return f"Seeded {len(booked)} reservations from other residents."


def _health():
    now = _now().isoformat()
    return {
        "status": "ok",
        "service": "thermosync-api",
        "version": VERSION,
        "time": now,
        "serverTime": now,
        "persistence": "dynamodb" if os.getenv("THERMOSYNC_TABLE", "").strip() else "memory",
        "demoTools": _demo_tools_enabled(),
        "rules": {
            "reheatGapMinutes": _reheat_gap_minutes(),
            "checkInGraceMinutes": CHECK_IN_GRACE_MINUTES,
            "waitlistOfferMinutes": WAITLIST_CHECK_IN_MINUTES,
            "maxBookingsPerDay": MAX_BOOKINGS_PER_DAY,
        },
    }


def _configured_store():
    global _API_STORE, _API_STORE_CONFIG
    config = (
        os.getenv("THERMOSYNC_STORE", "memory"),
        os.getenv("THERMOSYNC_FILE_STORE", ""),
        os.getenv("THERMOSYNC_TABLE", ""),
        os.getenv("DYNAMODB_ENDPOINT", ""),
        os.getenv("AWS_REGION", ""),
    )
    if _API_STORE is None or config != _API_STORE_CONFIG:
        _API_STORE = create_store(
            mode=config[0],
            file_path=config[1] or None,
            table_name=config[2] or None,
            endpoint_url=config[3] or None,
        )
        _API_STORE_CONFIG = config
    return _API_STORE


def _dispatch(action, data, event, slots, now):
    slot_id = data.get("slotId")
    student_id = _authenticated_student_id(event)
    if student_id is None:
        student_id = data.get("studentId")
    if action == "book":
        return _book(slots, slot_id, now, student_id), student_id
    if action == "waitlist":
        return _waitlist(slots, slot_id, now, student_id), student_id
    if action == "check-in":
        return _check_in(slots, slot_id, data.get("bookingCode"), now, student_id), student_id
    if action == "cancel":
        return _cancel(slots, slot_id, data.get("bookingCode"), now, student_id), student_id
    if action == "expire":
        return "Sessions refreshed.", student_id
    if action in ("seed", "reset"):
        if not _demo_tools_enabled():
            raise ApiError(403, "Demo tools are disabled on this deployment.")
        return (_seed(slots, now) if action == "seed" else _reset(slots)), student_id
    raise ApiError(404, "Unknown API action.")


def handler(event, _context):
    try:
        path = (event.get("path") or "").rstrip("/")
        if path in (
            "/api/status",
            "/api/colleges",
            "/api/users",
            "/api/me",
            "/api/me/stats",
            "/api/me/reservations",
        ) or path.startswith(
            (
                "/api/colleges/",
                "/api/hostels/",
                "/api/org/",
                "/api/bathrooms/",
                "/api/areas/",
                "/api/demo/",
            )
        ):
            result = _v3_handler(event, _configured_store())
            if result is not None:
                return result
        action = (event.get("path") or "").rstrip("/").split("/")[-1]
        if event.get("httpMethod") == "OPTIONS":
            return _response(200, {})
        if action == "health":
            return _response(200, _health())
        with _STATE_LOCK:
            body = event.get("body") or "{}"
            if event.get("isBase64Encoded"):
                raise ApiError(400, "Encoded request bodies are not supported.")
            data = json.loads(body) if isinstance(body, str) else body
            if not isinstance(data, dict):
                raise ApiError(400, "The request body must be a JSON object.")
            payload_slots = data.get("slots")
            _validate_payload_slots(payload_slots)

            table = _table()
            revision = _load_state(table) if table else 0
            before = json.dumps(_SERVER_SLOTS, sort_keys=True)
            slots = _server_slots(payload_slots)
            now = _now()
            _expire_no_shows(slots, now)
            failure = None
            try:
                message, student_id = _dispatch(action, data, event, slots, now)
            except ApiError as error:
                failure = error
            if table and json.dumps(slots, sort_keys=True) != before:
                _save_state(table, slots, revision)
            if failure:
                raise failure
            return _response(
                200,
                {"slots": _client_slots(slots, student_id), "message": message},
            )
    except ApiError as error:
        return _response(error.status_code, {"message": error.message})
    except Exception as error:
        message = str(error).strip() or "The API encountered an unexpected server error."
        return _response(
            500,
            {
                "message": f"Internal server error: {message}",
                "code": "internal_error",
            },
        )
    except (json.JSONDecodeError, AttributeError, TypeError):
        return _response(400, {"message": "The request body is not valid JSON."})


def _response(status_code, payload):
    return {
        "statusCode": status_code,
        "headers": {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": os.getenv(
                "THERMOSYNC_ALLOWED_ORIGIN", "http://localhost:5173"
            ),
            "Access-Control-Allow-Headers": "Content-Type,Authorization,If-None-Match",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        },
        "body": json.dumps(payload),
    }


def _client_slots(slots, student_id):
    visible_slots = json.loads(json.dumps(slots))
    for slot in visible_slots:
        owns_slot = bool(student_id) and slot.get("studentId") == student_id
        if not owns_slot:
            slot["studentId"] = None
            slot["bookingCode"] = None
        history = slot.get("bookingHistory")
        if not isinstance(history, list):
            history = []
        slot["bookingHistory"] = [
            booking
            for booking in history
            if isinstance(booking, dict)
            and bool(student_id)
            and booking.get("studentId") == student_id
        ]
        waitlist = slot.get("waitlist")
        if not isinstance(waitlist, list):
            waitlist = []
        slot["waitlist"] = [
            entry
            if isinstance(entry, dict)
            and bool(student_id)
            and entry.get("studentId") == student_id
            else {"joinedAt": entry.get("joinedAt")}
            for entry in waitlist
            if isinstance(entry, dict)
        ]
    return visible_slots
