import json
import secrets
from datetime import datetime, timedelta


CHECK_IN_GRACE_MINUTES = 3
REHEAT_GAP_MINUTES = 5


class ApiError(Exception):
    def __init__(self, status_code, message):
        self.status_code = status_code
        self.message = message


def _now():
    return datetime.now().astimezone()


def _parse_time(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        raise ApiError(400, "A slot has an invalid time.")
    if parsed.tzinfo is None:
        raise ApiError(400, "Slot times must include a timezone.")
    return parsed


def _find_slot(slots, slot_id):
    for slot in slots:
        if slot.get("id") == slot_id:
            return slot
    raise ApiError(404, "We couldn't find that session. Refresh and try again.")


def _expire_no_shows(slots, now):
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

        if now < _parse_time(slot.get("endAt")):
            slot.update(
                {
                    "status": "available",
                    "bookingCode": None,
                    "bookedAt": None,
                    "checkInDeadline": None,
                }
            )
        else:
            slot["status"] = "missed"
        changed = True
    return changed


def _book(slots, slot_id, now):
    slot = _find_slot(slots, slot_id)
    if slot.get("status") != "available":
        raise ApiError(409, "That session was just reserved. Please choose another.")

    start = _parse_time(slot.get("startAt"))
    end = _parse_time(slot.get("endAt"))
    if start <= now:
        raise ApiError(409, "That session has already started. Choose a future time.")

    geyser_id = slot.get("geyserId")
    for other in slots:
        if other.get("id") == slot_id or other.get("geyserId") != geyser_id:
            continue
        if other.get("status") not in ("booked", "checked_in"):
            continue
        other_end = _parse_time(other.get("endAt"))
        if other_end + timedelta(minutes=REHEAT_GAP_MINUTES) > start:
            raise ApiError(
                409,
                "This geyser needs a 5-minute reheating gap after another reservation.",
            )

    booked_at = now.isoformat()
    deadline = start + timedelta(minutes=CHECK_IN_GRACE_MINUTES)
    slot.update(
        {
            "status": "booked",
            "bookingCode": secrets.token_hex(3).upper(),
            "bookedAt": booked_at,
            "checkInDeadline": deadline.isoformat(),
        }
    )
    return "Session reserved. Keep your check-in code handy."


def _check_in(slots, slot_id, booking_code, now):
    slot = _find_slot(slots, slot_id)
    if slot.get("status") != "booked":
        raise ApiError(409, "This reservation is no longer waiting for check-in.")
    if not booking_code or slot.get("bookingCode") != booking_code:
        raise ApiError(403, "The check-in code doesn't match this reservation.")
    if now > _parse_time(slot.get("checkInDeadline")):
        _expire_no_shows(slots, now)
        raise ApiError(409, "The check-in window has passed; this session was released.")
    slot["status"] = "checked_in"
    return "You're checked in. Enjoy your session!"


def _cancel(slots, slot_id, booking_code, now):
    slot = _find_slot(slots, slot_id)
    if slot.get("status") != "booked" or slot.get("bookingCode") != booking_code:
        raise ApiError(409, "This reservation can't be cancelled.")
    if now >= _parse_time(slot.get("startAt")):
        raise ApiError(409, "A session can't be cancelled once it has started.")
    slot.update(
        {
            "status": "available",
            "bookingCode": None,
            "bookedAt": None,
            "checkInDeadline": None,
        }
    )
    return "Reservation cancelled. The session is available again."


def handler(event, _context):
    try:
        body = event.get("body") or "{}"
        if event.get("isBase64Encoded"):
            raise ApiError(400, "Encoded request bodies are not supported.")
        data = json.loads(body) if isinstance(body, str) else body
        slots = data.get("slots")
        if not isinstance(slots, list):
            raise ApiError(400, "The request must include the current slot list.")

        now = _now()
        _expire_no_shows(slots, now)
        path = event.get("path", "")
        action = path.rstrip("/").split("/")[-1]
        slot_id = data.get("slotId")
        if action == "book":
            message = _book(slots, slot_id, now)
        elif action == "check-in":
            message = _check_in(slots, slot_id, data.get("bookingCode"), now)
        elif action == "cancel":
            message = _cancel(slots, slot_id, data.get("bookingCode"), now)
        elif action == "expire":
            message = "Sessions refreshed."
        else:
            raise ApiError(404, "Unknown API action.")

        return _response(200, {"slots": slots, "message": message})
    except ApiError as error:
        return _response(error.status_code, {"message": error.message})
    except (json.JSONDecodeError, AttributeError, TypeError):
        return _response(400, {"message": "The request body is not valid JSON."})


def _response(status_code, payload):
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(payload),
    }
