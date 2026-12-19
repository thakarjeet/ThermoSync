from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo


SLOT_DURATION_MINUTES = 20
REHEAT_COOLDOWN_MINUTES = 2
CLEANING_BREAK_DURATION_MINUTES = 30
CLEANING_BREAK_TARGETS = (10 * 60, 15 * 60)
ACTIVE_WINDOWS = ((0, 60), (5 * 60, 24 * 60))


def _iso_utc(value):
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace(
        "+00:00", "Z"
    )


def _local_start(day, minute_of_day, zone):
    return datetime.combine(
        day,
        time(minute_of_day // 60, minute_of_day % 60),
        tzinfo=zone,
    )


def _slot_end(start):
    return (start.astimezone(timezone.utc) + timedelta(minutes=SLOT_DURATION_MINUTES)).astimezone(
        start.tzinfo
    )


def _apply_cleaning_breaks(slots, day, zone):
    by_bathroom = {}
    for slot in slots:
        by_bathroom.setdefault(slot["bathroomId"], []).append(slot)

    for bathroom_slots in by_bathroom.values():
        ordered = sorted(bathroom_slots, key=lambda slot: slot["startAt"])
        for target_minute in CLEANING_BREAK_TARGETS:
            target = _local_start(day, target_minute, zone)
            target_utc = target.astimezone(timezone.utc)
            nearest_end = min(
                (datetime.fromisoformat(slot["endAt"].replace("Z", "+00:00")) for slot in ordered),
                key=lambda end: abs(
                    end.astimezone(timezone.utc) - target_utc
                ),
                default=None,
            )
            if nearest_end is None:
                continue

            break_start = nearest_end.astimezone(timezone.utc)
            break_end = break_start + timedelta(minutes=CLEANING_BREAK_DURATION_MINUTES)
            for slot in ordered:
                slot_start = datetime.fromisoformat(
                    slot["startAt"].replace("Z", "+00:00")
                )
                slot_end = datetime.fromisoformat(slot["endAt"].replace("Z", "+00:00"))
                if (
                    slot_start < break_end
                    and slot_end > break_start
                ):
                    slot["status"] = "cleaning"
                    slot["cleaningBreakStartAt"] = _iso_utc(break_start)
                    slot["cleaningBreakEndAt"] = _iso_utc(break_end)


def generate_daily_slots(
    session_date,
    bathroom_id,
    time_zone,
    saved_slots=None,
):
    """Generate the canonical schedule for one bathroom and hostel-local day."""
    if not isinstance(session_date, date):
        raise TypeError("session_date must be a datetime.date")
    if not isinstance(bathroom_id, str) or not bathroom_id.strip():
        raise ValueError("bathroom_id must be a non-empty string")
    zone = ZoneInfo(time_zone)
    saved_by_id = {
        slot["id"]: slot
        for slot in (saved_slots or [])
        if isinstance(slot, dict) and isinstance(slot.get("id"), str)
    }
    slots = []

    for window_start, window_end in ACTIVE_WINDOWS:
        minute_of_day = window_start
        while minute_of_day + SLOT_DURATION_MINUTES <= window_end:
            start = _local_start(session_date, minute_of_day, zone)
            end = _slot_end(start)
            slot_id = (
                f"{bathroom_id}_{session_date:%Y%m%d}_"
                f"{minute_of_day // 60:02d}{minute_of_day % 60:02d}"
            )
            fresh = {
                "id": slot_id,
                "bathroomId": bathroom_id,
                "startAt": _iso_utc(start),
                "endAt": _iso_utc(end),
                "status": "available",
                "bookingCode": None,
                "bookedAt": None,
                "checkInDeadline": None,
                "waitlist": [],
                "waitlistClosed": False,
                "bookingHistory": [],
            }
            saved = saved_by_id.get(slot_id)
            if saved is not None:
                for key in (
                    "status",
                    "bookingCode",
                    "bookedAt",
                    "checkInDeadline",
                    "studentId",
                    "waitlist",
                    "waitlistClosed",
                    "bookingHistory",
                ):
                    if saved.get(key) is not None:
                        fresh[key] = saved[key]
            slots.append(fresh)
            minute_of_day += SLOT_DURATION_MINUTES + REHEAT_COOLDOWN_MINUTES

    _apply_cleaning_breaks(slots, session_date, zone)
    return slots
