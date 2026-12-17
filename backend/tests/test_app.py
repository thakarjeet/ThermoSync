import unittest
from datetime import datetime, timedelta, timezone

from backend.src.app import ApiError, _book, _check_in, _expire_no_shows


class BookingRulesTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)
        self.slot = {
            "id": "slot-1",
            "geyserId": "wing-a",
            "startAt": (self.now + timedelta(minutes=10)).isoformat(),
            "endAt": (self.now + timedelta(minutes=20)).isoformat(),
            "status": "available",
            "bookingCode": None,
            "bookedAt": None,
            "checkInDeadline": None,
        }

    def test_booking_creates_code_and_check_in_deadline(self):
        message = _book([self.slot], "slot-1", self.now)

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
            _book([self.slot], "slot-1", self.now)

        self.assertEqual(error.exception.status_code, 409)

    def test_booking_respects_reheating_gap_for_the_same_geyser(self):
        previous = {
            "id": "previous",
            "geyserId": "wing-a",
            "endAt": (self.now + timedelta(minutes=7)).isoformat(),
            "status": "booked",
        }

        with self.assertRaises(ApiError) as error:
            _book([previous, self.slot], "slot-1", self.now)

        self.assertEqual(error.exception.status_code, 409)
        self.assertIn("reheating gap", error.exception.message)

    def test_no_show_is_released_while_session_is_still_running(self):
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
        self.assertEqual(self.slot["status"], "available")
        self.assertIsNone(self.slot["bookingCode"])

    def test_check_in_requires_the_matching_code(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
            }
        )

        with self.assertRaises(ApiError) as error:
            _check_in([self.slot], "slot-1", "WRONG1", self.now)

        self.assertEqual(error.exception.status_code, 403)
        self.assertEqual(self.slot["status"], "booked")

    def test_check_in_marks_the_reservation(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "checkInDeadline": (self.now + timedelta(minutes=13)).isoformat(),
            }
        )

        message = _check_in([self.slot], "slot-1", "ABC123", self.now)

        self.assertIn("checked in", message)
        self.assertEqual(self.slot["status"], "checked_in")


if __name__ == "__main__":
    unittest.main()
