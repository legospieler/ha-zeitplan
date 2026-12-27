"""Regression tests for dashboard read-path performance helpers."""
from datetime import date
import importlib.util
from pathlib import Path
import unittest

MODULE = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "performance.py"
SPEC = importlib.util.spec_from_file_location("zeitplan_performance", MODULE)
PERFORMANCE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PERFORMANCE)


class CalendarCandidateDayTests(unittest.TestCase):
    def test_weekly_candidates_only_include_selected_weekdays_and_interval(self):
        schedule = {
            "repeat_type": "weekly",
            "start_date": "2026-12-01",
            "end_date": "2026-12-31",
            "weekdays": [0, 2, 4],
            "interval_weeks": 2,
        }
        days = PERFORMANCE.calendar_candidate_days(schedule, date(2026, 12, 1), 31)
        self.assertEqual(
            [day.isoformat() for day in days],
            ["2026-12-01", "2026-12-03", "2026-12-05",
             "2026-12-15", "2026-12-17", "2026-12-19",
             "2026-12-29", "2026-12-31"],
        )

    def test_start_and_end_dates_are_respected(self):
        schedule = {
            "start_date": "2026-12-03",
            "end_date": "2026-12-10",
            "weekdays": [0, 3],
            "interval_weeks": 1,
        }
        days = PERFORMANCE.calendar_candidate_days(schedule, date(2026, 12, 1), 14)
        self.assertEqual([day.isoformat() for day in days], ["2026-12-03", "2026-12-07", "2026-12-10"])

    def test_non_weekly_schedules_keep_full_scan(self):
        schedule = {"repeat_type": "once", "start_date": "2026-12-03"}
        days = PERFORMANCE.calendar_candidate_days(schedule, date(2026, 12, 1), 5)
        self.assertEqual(len(days), 5)

    def test_malformed_legacy_schedule_falls_back_to_full_scan(self):
        days = PERFORMANCE.calendar_candidate_days({"weekdays": [0]}, date(2026, 12, 1), 5)
        self.assertEqual(len(days), 5)


if __name__ == "__main__":
    unittest.main()
