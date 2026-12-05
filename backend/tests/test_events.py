import json
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

from bson import BSON, ObjectId
from bson.codec_options import CodecOptions
from pydantic import ValidationError

from models.event import EventCreate, EventDB, EventPublic, EventRepetition, EventUpdate
from models.types import MAX_BSON_INT64, MAX_TAGS_PER_ITEM


NOW = datetime(2030, 6, 1, tzinfo=timezone.utc)
START = "2030-07-01T00:30:00+02:00"
START_UTC = datetime(2030, 6, 30, 22, 30, tzinfo=timezone.utc)
LOCAL_DAY = date(2030, 7, 1)
EVENT_ID, USER_ID = ObjectId(), ObjectId()
TAG_ID = ObjectId("abcdef0123456789abcdef01")


def event_fields(**values):
    return {
        "title": "Study group",
        "start_time": START,
        "duration_minutes": 45,
        "timezone": "Europe/Prague",
        **values,
    }


def stored_event(**values):
    return EventDB(
        _id=EVENT_ID, user_id=USER_ID, created_at=NOW, updated_at=NOW,
        **event_fields(**values),
    )


class EventValidationTests(unittest.TestCase):
    def setUp(self):
        clock = self.enterContext(patch("models.event.datetime", wraps=datetime))
        clock.now.return_value = NOW

    def test_create_defaults_and_required_fields(self):
        fields = event_fields()
        event = EventCreate(**fields)
        self.assertEqual(event.start_time, START_UTC)
        self.assertIs(event.start_time.tzinfo, timezone.utc)
        self.assertEqual(event.timezone, "Europe/Prague")
        self.assertIsNone(event.description)
        self.assertIsNone(event.repetition)
        self.assertEqual((event.exceptions, event.reminders, event.tags), ([], [], []))

        without_duration = {key: value for key, value in fields.items() if key != "duration_minutes"}
        self.assertIsNone(EventCreate.model_validate(without_duration).duration_minutes)
        self.assertIsNone(EventCreate(**event_fields(duration_minutes=None)).duration_minutes)
        for missing in without_duration:
            with self.subTest(missing=missing), self.assertRaises(ValidationError) as error:
                EventCreate.model_validate({key: value for key, value in fields.items() if key != missing})
            self.assertEqual(error.exception.errors()[0]["loc"], (missing,))

        for field in ("_id", "user_id", "created_at", "updated_at", "end_time", "event_timezone"):
            with self.subTest(field=field), self.assertRaisesRegex(ValidationError, "Extra inputs"):
                EventCreate(**event_fields(**{field: None}))

    def test_text_validation(self):
        event = EventCreate(**event_fields(title="a" * 150, description="a" * 600))
        self.assertEqual(len(event.title), 150)
        self.assertEqual(len(event.description), 600)
        for field, value in (
            ("title", ""), ("title", " \t\n"), ("title", "a" * 151), ("title", None),
            ("description", ""), ("description", " \t\n"), ("description", "a" * 601),
        ):
            with self.subTest(field=field, value=value), self.assertRaises(ValidationError):
                EventCreate(**event_fields(**{field: value}))

    def test_serializes_one_series_for_mongo_and_public_json(self):
        event = EventCreate.model_validate_json(json.dumps(event_fields(
            description="Review the exercises",
            repetition={"repetition_type": "weekly", "target_day": ["mo", "th"], "until": "2030-08-01"},
            exceptions=["2030-07-04"], reminders=[0, 60], tags=[str(TAG_ID).upper()],
        )))
        self.assertEqual(event.exceptions, [date(2030, 7, 4)])
        self.assertEqual(event.tags, [str(TAG_ID)])
        db_event = stored_event(**event.model_dump())
        document = db_event.to_mongo()
        self.assertEqual(document["_id"], EVENT_ID)
        self.assertEqual(document["user_id"], USER_ID)
        self.assertEqual(document["tags"], [TAG_ID])
        self.assertEqual(document["start_time"], START_UTC)
        self.assertEqual(document["exceptions"], ["2030-07-04"])
        self.assertEqual(document["repetition"], {
            "repetition_type": "weekly", "interval": 1, "target_day": ["mo", "th"], "until": "2030-08-01",
        })

        decoded = BSON.encode(document).decode(CodecOptions(tz_aware=True))
        self.assertEqual(EventDB.model_validate(decoded), db_event)
        public = json.loads(EventPublic.model_validate(decoded).model_dump_json(by_alias=True))
        self.assertEqual(public["id"], str(EVENT_ID))
        self.assertNotIn("_id", public)
        self.assertNotIn("user_id", public)
        self.assertEqual(public["tags"], [str(TAG_ID)])
        self.assertEqual(public["start_time"], "2030-06-30T22:30:00Z")
        self.assertEqual(public["created_at"], "2030-06-01T00:00:00Z")
        self.assertEqual(public["exceptions"], ["2030-07-04"])
        self.assertEqual(public["repetition"], document["repetition"])

    def test_duration_timezone_and_aware_start_validation(self):
        for duration in (0, -1, True, 1.0, "1", MAX_BSON_INT64 + 1):
            with self.subTest(duration=duration), self.assertRaises(ValidationError):
                EventCreate(**event_fields(duration_minutes=duration))
        for zone in ("Europe/Invalid", "GMT+02:00", "../UTC", "localtime", ""):
            with self.subTest(zone=zone), self.assertRaisesRegex(ValidationError, "valid IANA timezone"):
                EventCreate(**event_fields(timezone=zone))
        with self.assertRaises(ValidationError) as error:
            EventCreate(**event_fields(start_time="2030-07-01T00:30:00"))
        self.assertEqual(error.exception.errors()[0]["type"], "timezone_aware")
        self.assertEqual(EventCreate(**event_fields(timezone="UTC")).start_time, START_UTC)

    def test_reminders_exceptions_and_tags(self):
        self.assertEqual(EventCreate(**event_fields(reminders=[0, 40320])).reminders, [0, 40320])
        for reminders in (None, "0", [-1], [True], [1.0], ["1"], [40321], [0, 0], list(range(6))):
            with self.subTest(reminders=reminders), self.assertRaises(ValidationError):
                EventCreate(**event_fields(reminders=reminders))
        for exceptions in (
            None, "2030-07-01", [None], ["2030-02-30"], ["20300701"], [START_UTC], ["2030-07-01T00:00:00"],
            [LOCAL_DAY, "2030-07-01"], [LOCAL_DAY + timedelta(days=index) for index in range(301)],
        ):
            with self.subTest(exceptions=str(exceptions)[:100]), self.assertRaises(ValidationError):
                EventCreate(**event_fields(repetition={"repetition_type": "daily"}, exceptions=exceptions))
        with self.assertRaisesRegex(ValidationError, "exceptions are only allowed for repeating events"):
            EventCreate(**event_fields(exceptions=[LOCAL_DAY]))
        for tags in (None, ["invalid"], [TAG_ID, str(TAG_ID).upper()], [ObjectId()] * (MAX_TAGS_PER_ITEM + 1)):
            with self.subTest(tags=str(tags)[:100]), self.assertRaises(ValidationError):
                EventCreate(**event_fields(tags=tags))
        for field in ("_id", "user_id"):
            document = stored_event().to_mongo()
            document[field] = "bad id"
            with self.subTest(field=field), self.assertRaisesRegex(ValidationError, "Invalid ObjectId"):
                EventDB.model_validate(document)

    def test_repetition_rules_and_limits(self):
        for frequency in ("daily", "monthly", "yearly"):
            with self.subTest(frequency=frequency):
                rule = EventRepetition(repetition_type=frequency)
                self.assertEqual(rule.interval, 1)
                self.assertEqual(rule.target_day, [])
                self.assertIsNone(rule.until)
                self.assertEqual(EventRepetition(repetition_type=frequency, interval=365).interval, 365)

        cases = (
            ({"repetition_type": "never"}, "daily"),
            ({"repetition_type": "weekly"}, "at least one weekday"),
            ({"repetition_type": "weekly", "target_day": []}, "at least one weekday"),
            ({"repetition_type": "daily", "target_day": ["mo"]}, "only used for weekly"),
            ({"repetition_type": "weekly", "target_day": ["mo", "mo"]}, "duplicate"),
            ({"repetition_type": "weekly", "target_day": ["monday"]}, "mo"),
            ({"repetition_type": "weekly", "target_days": ["mo"]}, "Extra inputs"),
            ({"repetition_type": "daily", "until": START}, "YYYY-MM-DD"),
        )
        for rule, message in cases:
            with self.subTest(rule=rule), self.assertRaisesRegex(ValidationError, message):
                EventRepetition.model_validate(rule)
        for interval in (0, -1, 366, 1.0, True, "1"):
            with self.subTest(interval=interval), self.assertRaises(ValidationError):
                EventRepetition(repetition_type="daily", interval=interval)

    def test_until_is_inclusive_in_the_events_timezone(self):
        for until in ("2030-07-01", "2030-07-02", None):
            with self.subTest(until=until):
                rule = EventCreate(**event_fields(repetition={"repetition_type": "daily", "until": until})).repetition
                self.assertEqual(rule.until, date.fromisoformat(until) if until else None)

        rule = {"repetition_type": "daily", "until": "2030-06-30"}
        self.assertEqual(EventCreate(**event_fields(timezone="UTC", repetition=rule)).repetition.until, START_UTC.date())
        with self.assertRaisesRegex(ValidationError, "cannot precede the event's starting local date"):
            EventCreate(**event_fields(repetition=rule))
        existing = stored_event(timezone="UTC", repetition=rule)
        with self.assertRaisesRegex(ValidationError, "cannot precede the event's starting local date"):
            EventUpdate(timezone="Europe/Prague").apply_to(existing)
        existing = stored_event(repetition={"repetition_type": "daily", "until": LOCAL_DAY})
        with self.assertRaisesRegex(ValidationError, "cannot precede the event's starting local date"):
            EventUpdate(start_time="2030-07-02T00:30:00+02:00").apply_to(existing)

    def test_partial_updates_preserve_omitted_fields_and_clear_optional_fields(self):
        existing = stored_event(
            description="Old description",
            repetition={"repetition_type": "weekly", "interval": 2, "target_day": ["mo"], "until": LOCAL_DAY},
            exceptions=[LOCAL_DAY], tags=[TAG_ID],
        )
        patch_title = EventUpdate(title="New title")
        self.assertEqual(patch_title.model_dump(exclude_unset=True), {"title": "New title"})
        updated = patch_title.apply_to(existing)
        self.assertEqual(updated, existing.model_copy(update={"title": "New title"}))

        replacement = EventUpdate(repetition={"repetition_type": "weekly", "target_day": ["th"], "until": None})
        updated = replacement.apply_to(existing)
        self.assertIsNone(updated.repetition.until)
        self.assertEqual(updated.repetition.interval, 1)
        self.assertEqual(updated.repetition.target_day, ["th"])
        self.assertEqual(updated.exceptions, [LOCAL_DAY])
        self.assertEqual(existing.repetition.until, LOCAL_DAY)

        with self.assertRaisesRegex(ValidationError, "exceptions are only allowed for repeating events"):
            EventUpdate(repetition=None).apply_to(existing)
        with self.assertRaisesRegex(ValidationError, "exceptions are only allowed for repeating events"):
            EventUpdate(exceptions=[LOCAL_DAY]).apply_to(stored_event())
        clear = EventUpdate(repetition=None, description=None, exceptions=[], tags=[])
        self.assertEqual(clear.model_dump(exclude_unset=True), {
            "repetition": None, "description": None, "exceptions": [], "tags": [],
        })
        updated = clear.apply_to(existing)
        self.assertIsNone(updated.repetition)
        self.assertIsNone(updated.description)
        self.assertEqual(updated.exceptions, [])
        self.assertEqual(updated.tags, [])

    def test_update_rejects_empty_unknown_and_nonnullable_fields(self):
        for patch_fields in (
            {}, {"user_id": USER_ID}, {"repetition": {"until": None}},
            *({field: None} for field in ("title", "start_time", "timezone", "exceptions", "reminders", "tags")),
        ):
            with self.subTest(patch_fields=patch_fields), self.assertRaises(ValidationError):
                EventUpdate.model_validate(patch_fields)

    def test_creation_rejects_past_starts_and_updates_can_keep_historical_starts(self):
        past = NOW - timedelta(days=1)
        self.assertEqual(EventCreate(**event_fields(start_time=NOW)).start_time, NOW)
        with self.assertRaisesRegex(ValidationError, "start_time cannot be in the past"):
            EventCreate(**event_fields(start_time=NOW - timedelta(microseconds=1)))

        historical = stored_event(start_time=past, repetition={"repetition_type": "daily"})
        public = EventPublic.model_validate(historical.to_mongo())
        self.assertEqual(public.start_time, past)
        self.assertEqual(EventUpdate(title="Renamed").apply_to(historical).start_time, past)
        self.assertEqual(EventUpdate(start_time="2030-05-31T02:00:00+02:00").apply_to(historical), historical)
        self.assertEqual(EventUpdate(start_time=NOW).apply_to(historical).start_time, NOW)
        with self.assertRaisesRegex(ValueError, "changed start_time cannot be in the past"):
            EventUpdate(start_time=past + timedelta(minutes=5)).apply_to(historical)
