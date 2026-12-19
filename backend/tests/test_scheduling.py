import json
import unittest
from datetime import date
from pathlib import Path

from backend.src.scheduling import generate_daily_slots


FIXTURE_PATH = Path(__file__).parent / "fixtures" / "schedule_golden.json"


class ScheduleGenerationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))

    def test_schedule_matches_javascript_golden_file(self):
        slots = generate_daily_slots(
            date.fromisoformat(self.fixture["date"]),
            self.fixture["bathroomId"],
            self.fixture["timeZone"],
        )

        self.assertEqual(slots, self.fixture["slots"])

    def test_schedule_uses_the_hostel_local_date_not_utc_midnight(self):
        slots = generate_daily_slots(
            date(2026, 12, 17), "bathroom-a", "Asia/Kolkata"
        )
        first = slots[0]
        five_am = next(
            slot for slot in slots if slot["id"].endswith("_0500")
        )

        self.assertEqual(first["id"], "bathroom-a_20261217_0000")
        self.assertEqual(first["startAt"], "2026-12-16T18:30:00.000Z")
        self.assertEqual(five_am["startAt"], "2026-12-16T23:30:00.000Z")
        self.assertEqual(len(slots), 53)

    def test_saved_booking_state_is_preserved_without_changing_canonical_times(self):
        initial = generate_daily_slots(
            date(2026, 12, 17), "bathroom-a", "Asia/Kolkata"
        )[0]
        saved = {
            **initial,
            "status": "booked",
            "bookingCode": "ABC123",
            "startAt": "1999-01-01T00:00:00.000Z",
        }

        refreshed = generate_daily_slots(
            date(2026, 12, 17), "bathroom-a", "Asia/Kolkata", [saved]
        )[0]

        self.assertEqual(refreshed["status"], "booked")
        self.assertEqual(refreshed["bookingCode"], "ABC123")
        self.assertEqual(refreshed["startAt"], initial["startAt"])


if __name__ == "__main__":
    unittest.main()
