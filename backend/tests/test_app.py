import unittest
from datetime import datetime, timedelta, timezone
import threading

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
                "endAt": (self.now + timedelta(minutes=20)).isoformat(),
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
                "endAt": (self.now + timedelta(minutes=10)).isoformat(),
            }
        )

        message = _check_in(
            [self.slot],
            "slot-1",
            "ABC123",
            self.now + timedelta(minutes=3),
        )

        self.assertIn("checked in", message)

    def test_check_in_is_rejected_after_deadline_and_releases_slot(self):
        self.slot.update(
            {
                "status": "booked",
                "bookingCode": "ABC123",
                "startAt": self.now.isoformat(),
                "checkInDeadline": (self.now + timedelta(minutes=3)).isoformat(),
                "endAt": (self.now + timedelta(minutes=10)).isoformat(),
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
        self.assertEqual(self.slot["status"], "available")

    def test_reheating_gap_is_independent_per_geyser(self):
        previous = {
            "id": "previous",
            "geyserId": "wing-b",
            "endAt": (self.now + timedelta(minutes=7)).isoformat(),
            "status": "booked",
        }

        message = _book(
            [previous, self.slot],
            "slot-1",
            self.now,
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
                _book(slots, "slot-1", self.now)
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


if __name__ == "__main__":
    unittest.main()
