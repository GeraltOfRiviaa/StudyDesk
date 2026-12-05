import unittest
from datetime import date, datetime, timedelta, timezone

from bson import ObjectId

from core.event_occurrences import (
    MAX_CANDIDATES,
    MAX_RANGE_DAYS,
    EventOccurrence,
    get_occurrences,
    is_occurrence_date,
)
from models.event import EventDB, EventPublic
from models.types import MAX_BSON_INT64


EVENT_ID = ObjectId("abcdef0123456789abcdef01")
OWNER_ID = ObjectId("abcdef0123456789abcdef02")


def utc(year, month, day, hour=0, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=timezone.utc)


def event(start_time, *, timezone="UTC", duration_minutes=60, repetition=None, exceptions=()):
    return EventDB(
        _id=EVENT_ID, user_id=OWNER_ID, title="Study group", start_time=start_time, timezone=timezone,
        duration_minutes=duration_minutes, repetition=repetition, exceptions=list(exceptions),
        created_at=utc(2026, 1, 1), updated_at=utc(2026, 1, 2),
    )


def dates(occurrences):
    return [occurrence.occurrence_date for occurrence in occurrences]


class EventOccurrenceTests(unittest.TestCase):
    def test_one_time_event_uses_local_date_and_preserves_utc_instant(self):
        start = utc(2026, 1, 3, 0, 30)
        saved = event(start, timezone="America/New_York")
        public = EventPublic.model_validate(saved.to_mongo())
        expected = EventOccurrence(str(EVENT_ID), date(2026, 1, 2), start, utc(2026, 1, 3, 1, 30))

        self.assertEqual(get_occurrences(public, utc(2026, 1, 3, 1), utc(2026, 1, 3, 2)), [expected])
        self.assertTrue(is_occurrence_date(saved, date(2026, 1, 2)))
        self.assertFalse(is_occurrence_date(saved, date(2026, 1, 3)))

    def test_range_excludes_occurrences_touching_either_boundary(self):
        saved = event(utc(2026, 1, 3, 10))
        self.assertEqual(get_occurrences(saved, utc(2026, 1, 3, 9), utc(2026, 1, 3, 10)), [])
        self.assertEqual(get_occurrences(saved, utc(2026, 1, 3, 11), utc(2026, 1, 3, 12)), [])
        self.assertEqual(dates(get_occurrences(saved, utc(2026, 1, 3, 10), utc(2026, 1, 3, 11))), [date(2026, 1, 3)])

    def test_point_occurrences_respect_both_boundaries_and_repeat_across_dst(self):
        start = utc(2026, 3, 28, 7, 30)
        saved = event(start, timezone="Europe/Prague", duration_minutes=None, repetition={"repetition_type": "daily"})
        next_start = utc(2026, 3, 29, 6, 30)
        self.assertEqual(get_occurrences(saved, start - timedelta(minutes=1), start), [])
        self.assertEqual(get_occurrences(saved, start, next_start), [EventOccurrence(str(EVENT_ID), date(2026, 3, 28), start, None)])
        self.assertEqual(get_occurrences(saved, start + timedelta(microseconds=1), next_start + timedelta(minutes=1)), [
            EventOccurrence(str(EVENT_ID), date(2026, 3, 29), next_start, None),
        ])

    def test_daily_interval_is_anchored_and_until_is_inclusive(self):
        saved = event(utc(2026, 1, 1, 9), repetition={
            "repetition_type": "daily", "interval": 3, "until": "2026-01-10",
        })
        result = get_occurrences(saved, utc(2026, 1, 3), utc(2026, 1, 14))
        self.assertEqual(dates(result), [date(2026, 1, day) for day in (4, 7, 10)])
        for day, expected in ((4, True), (5, False), (10, True), (13, False)):
            with self.subTest(day=day):
                self.assertEqual(is_occurrence_date(saved, date(2026, 1, day)), expected)

    def test_until_uses_local_date_when_utc_is_on_the_previous_day(self):
        saved = event(utc(2026, 6, 1, 22, 30), timezone="Europe/Prague", repetition={
            "repetition_type": "daily", "until": "2026-06-03",
        })
        result = get_occurrences(saved, utc(2026, 6, 1), utc(2026, 6, 5))
        self.assertEqual(dates(result), [date(2026, 6, 2), date(2026, 6, 3)])
        self.assertEqual([occurrence.start_time for occurrence in result], [utc(2026, 6, day, 22, 30) for day in (1, 2)])

    def test_weekly_uses_monday_anchoring_and_only_selected_days(self):
        saved = event(utc(2026, 1, 7, 9), repetition={
            "repetition_type": "weekly", "interval": 2, "target_day": ["fr", "mo"],
        })
        result = get_occurrences(saved, utc(2026, 1, 1), utc(2026, 2, 3))
        self.assertEqual(dates(result), [date(2026, 1, day) for day in (9, 19, 23)] + [date(2026, 2, 2)])
        for day, expected in ((5, False), (7, False), (9, True), (12, False), (19, True)):
            with self.subTest(day=day):
                self.assertEqual(is_occurrence_date(saved, date(2026, 1, day)), expected)

    def test_weekly_original_start_appears_when_selected(self):
        saved = event(utc(2026, 1, 7, 9), repetition={
            "repetition_type": "weekly", "target_day": ["mo", "we", "fr"],
        })
        result = get_occurrences(saved, utc(2026, 1, 1), utc(2026, 1, 13))
        self.assertEqual(dates(result), [date(2026, 1, day) for day in (7, 9, 12)])
        self.assertEqual(result[0].start_time, saved.start_time)

    def test_monthly_skips_invalid_days_without_changing_the_anchor(self):
        for interval, expected_months in ((1, [1, 3, 5, 7, 8, 10, 12]), (2, [1, 3, 5, 7])):
            with self.subTest(interval=interval):
                saved = event(utc(2026, 1, 31, 9), repetition={"repetition_type": "monthly", "interval": interval})
                result = get_occurrences(saved, utc(2026, 1, 1), utc(2027, 1, 1))
                self.assertEqual(dates(result), [date(2026, month, 31) for month in expected_months])
                self.assertFalse(is_occurrence_date(saved, date(2026, 2, 28)))
                self.assertTrue(is_occurrence_date(saved, date(2026, 3, 31)))

    def test_yearly_keeps_original_month_day_and_skips_non_leap_years(self):
        saved = event(utc(2020, 2, 29, 9), repetition={
            "repetition_type": "yearly", "interval": 2, "until": "2024-02-29",
        })
        self.assertEqual(get_occurrences(saved, utc(2022, 1, 1), utc(2023, 1, 1)), [])
        self.assertEqual(dates(get_occurrences(saved, utc(2024, 1, 1), utc(2025, 1, 1))), [date(2024, 2, 29)])
        self.assertFalse(is_occurrence_date(saved, date(2022, 2, 28)))
        self.assertFalse(is_occurrence_date(saved, date(2028, 2, 29)))

    def test_excludes_only_matching_local_dates_in_an_indefinite_historical_series(self):
        saved = event(utc(2000, 5, 1, 10, 30), timezone="Pacific/Kiritimati", repetition={"repetition_type": "daily"},
                      exceptions=["2000-05-02", "2000-05-04", "2026-05-03"])
        original_document = saved.to_mongo()
        historical = get_occurrences(saved, utc(2000, 5, 1), utc(2000, 5, 5))
        self.assertEqual(dates(historical), [date(2000, 5, 3), date(2000, 5, 5)])
        self.assertEqual(historical[0].start_time, utc(2000, 5, 2, 10, 30))
        recent = get_occurrences(saved, utc(2026, 5, 1), utc(2026, 5, 4))
        self.assertEqual(dates(recent), [date(2026, 5, 2), date(2026, 5, 4)])
        self.assertTrue(is_occurrence_date(saved, date(2000, 5, 2)))
        self.assertTrue(is_occurrence_date(saved, date(2026, 5, 3)))
        self.assertFalse(is_occurrence_date(saved, date(2000, 5, 1)))
        self.assertEqual(saved.to_mongo(), original_document)

    def test_spring_gap_is_skipped_and_wall_time_is_preserved(self):
        saved = event(utc(2026, 3, 28, 1, 30), timezone="Europe/Prague", repetition={"repetition_type": "daily"})
        result = get_occurrences(saved, utc(2026, 3, 28), utc(2026, 3, 31))
        self.assertEqual(dates(result), [date(2026, 3, 28), date(2026, 3, 30)])
        self.assertEqual([occurrence.start_time for occurrence in result], [utc(2026, 3, 28, 1, 30), utc(2026, 3, 30, 0, 30)])
        self.assertFalse(is_occurrence_date(saved, date(2026, 3, 29)))

    def test_generated_ambiguous_time_uses_first_fold_and_elapsed_duration(self):
        saved = event(utc(2026, 10, 24, 0, 30), timezone="Europe/Prague", duration_minutes=120,
                      repetition={"repetition_type": "daily"})
        result = get_occurrences(saved, utc(2026, 10, 25), utc(2026, 10, 27))
        self.assertEqual([occurrence.start_time for occurrence in result], [utc(2026, 10, 25, 0, 30), utc(2026, 10, 26, 1, 30)])
        self.assertEqual(result[0].end_time, utc(2026, 10, 25, 2, 30))
        self.assertEqual(dates(result), [date(2026, 10, 25), date(2026, 10, 26)])
        self.assertTrue(is_occurrence_date(saved, date(2026, 10, 25)))

    def test_original_second_fold_keeps_the_stored_utc_instant(self):
        start = utc(2026, 10, 25, 1, 30)
        saved = event(start, timezone="Europe/Prague", repetition={"repetition_type": "daily"})
        self.assertEqual(get_occurrences(saved, utc(2026, 10, 25), utc(2026, 10, 25, 1)), [])
        result = get_occurrences(saved, utc(2026, 10, 25), utc(2026, 10, 26))
        self.assertEqual(result, [EventOccurrence(str(EVENT_ID), date(2026, 10, 25), start, utc(2026, 10, 25, 2, 30))])

    def test_duration_crossing_the_spring_transition_is_elapsed_time(self):
        saved = event(utc(2026, 3, 29, 0, 30), timezone="Europe/Prague", duration_minutes=120)
        result = get_occurrences(saved, utc(2026, 3, 29, 2), utc(2026, 3, 29, 3))
        self.assertEqual(result[0].end_time, utc(2026, 3, 29, 2, 30))

    def test_multi_day_events_include_overlapping_earlier_starts_in_order(self):
        saved = event(utc(2026, 1, 1, 9), duration_minutes=3 * 24 * 60, repetition={"repetition_type": "daily"})
        result = get_occurrences(saved, utc(2026, 1, 10, 9), utc(2026, 1, 10, 10))
        self.assertEqual(dates(result), [date(2026, 1, day) for day in (8, 9, 10)])
        self.assertEqual([occurrence.end_time for occurrence in result], [utc(2026, 1, day, 9) for day in (11, 12, 13)])
        self.assertEqual(len(set(result)), len(result))

    def test_distant_anchors_and_large_intervals(self):
        cases = (
            (utc(1900, 1, 1, 9), {"repetition_type": "daily"}, utc(2026, 7, 10, 9)),
            (utc(2026, 1, 7, 9), {"repetition_type": "weekly", "interval": 365, "target_day": ["we"]},
             utc(2026, 1, 7, 9) + timedelta(weeks=365 * 5)),
            (utc(2026, 1, 15, 9), {"repetition_type": "monthly", "interval": 365}, utc(2056, 6, 15, 9)),
            (utc(1950, 1, 15, 9), {"repetition_type": "yearly", "interval": 365}, utc(2315, 1, 15, 9)),
        )
        for start, rule, expected in cases:
            with self.subTest(rule=rule):
                saved = event(start, repetition=rule)
                result = get_occurrences(saved, expected, expected + timedelta(hours=2))
                self.assertEqual([occurrence.start_time for occurrence in result], [expected])
                self.assertTrue(is_occurrence_date(saved, expected.date()))

    def test_range_validation(self):
        saved = event(utc(2026, 1, 1))
        end = utc(2026, 1, 2)
        for bound in (date(2026, 1, 1), datetime(2026, 1, 1), datetime.fromisoformat("2026-01-01T00:00:00+01:00")):
            with self.subTest(bound=bound), self.assertRaisesRegex(ValueError, "timezone-aware UTC datetimes"):
                get_occurrences(saved, bound, end)
        for start in (end, end + timedelta(days=1)):
            with self.subTest(start=start), self.assertRaisesRegex(ValueError, "range_start must be before range_end"):
                get_occurrences(saved, start, end)
        start = utc(2026, 1, 1)
        self.assertEqual(len(get_occurrences(saved, start, start + timedelta(days=MAX_RANGE_DAYS))), 1)
        with self.assertRaisesRegex(ValueError, "cannot exceed 366 days"):
            get_occurrences(saved, start, start + timedelta(days=MAX_RANGE_DAYS, microseconds=1))

    def test_overlapping_candidates_are_bounded_even_for_a_short_range(self):
        start = utc(2000, 1, 1)
        saved = event(start, duration_minutes=(MAX_CANDIDATES + 1) * 24 * 60, repetition={"repetition_type": "daily"})
        limit_window = start + timedelta(days=MAX_CANDIDATES - 2, hours=1)
        # The conservative local date window includes one extra day beyond the UTC date of range_end.
        self.assertEqual(len(get_occurrences(saved, limit_window, limit_window + timedelta(hours=1))), MAX_CANDIDATES - 1)
        over_limit = limit_window + timedelta(days=1)
        with self.assertRaisesRegex(ValueError, "exceeds 10,000 candidates"):
            get_occurrences(saved, over_limit, over_limit + timedelta(hours=1))

    def test_datetime_boundaries_and_end_overflow(self):
        earliest = utc(1, 1, 1)
        saved = event(earliest, duration_minutes=3000, repetition={"repetition_type": "weekly", "target_day": ["mo"]})
        self.assertEqual(dates(get_occurrences(saved, earliest, utc(1, 1, 2))), [date.min])

        latest = utc(9999, 12, 31)
        monthly = event(utc(9999, 10, 31), repetition={"repetition_type": "monthly"})
        self.assertEqual(dates(get_occurrences(monthly, latest, utc(9999, 12, 31, 2))), [date.max])
        unrepresentable_start = event(utc(9999, 12, 31, 1), timezone="Etc/GMT+2", repetition={"repetition_type": "daily"})
        self.assertFalse(is_occurrence_date(unrepresentable_start, date.max))
        self.assertEqual(get_occurrences(unrepresentable_start, utc(9999, 12, 31, 2), utc(9999, 12, 31, 23)), [])

        for saved in (event(latest, duration_minutes=1440), event(utc(2026, 1, 1), duration_minutes=MAX_BSON_INT64)):
            with self.subTest(start_time=saved.start_time), self.assertRaisesRegex(ValueError, "end time is outside"):
                get_occurrences(saved, saved.start_time, saved.start_time + timedelta(hours=1))
        far_future = event(latest, duration_minutes=MAX_BSON_INT64)
        self.assertEqual(get_occurrences(far_future, utc(2026, 1, 1), utc(2026, 1, 2)), [])
