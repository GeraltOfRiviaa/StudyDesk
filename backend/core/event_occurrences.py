from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from models.event import EventPublic, EventRepetition
from models.types import RepetitionTypesEnum, WeekdayEnum


MAX_RANGE_DAYS = 366
MAX_CANDIDATES = 10_000
_MINUTE = timedelta(minutes=1)
_UTC_MIN = datetime.min.replace(tzinfo=timezone.utc)
_UTC_MAX = datetime.max.replace(tzinfo=timezone.utc)


@dataclass(frozen=True)
class EventOccurrence:
    event_id: str
    occurrence_date: date
    start_time: datetime
    end_time: datetime | None


def validate_occurrence_range(range_start: datetime, range_end: datetime) -> tuple[datetime, datetime]:
    """Check and normalize the UTC bounds shared by the engine and the API."""
    if any(not isinstance(bound, datetime) or bound.utcoffset() != timedelta(0) for bound in (range_start, range_end)):
        raise ValueError("range_start and range_end must be timezone-aware UTC datetimes")
    range_start = range_start.astimezone(timezone.utc)
    range_end = range_end.astimezone(timezone.utc)
    if range_start >= range_end:
        raise ValueError("range_start must be before range_end")
    if range_end - range_start > timedelta(days=MAX_RANGE_DAYS):
        raise ValueError(f"occurrence ranges cannot exceed {MAX_RANGE_DAYS} days")
    return range_start, range_end


def get_occurrences(event: EventPublic, range_start: datetime, range_end: datetime) -> list[EventOccurrence]:
    """Return the event's visible occurrences that overlap a bounded UTC range."""
    range_start, range_end = validate_occurrence_range(range_start, range_end)

    # CP1 permits BSON-sized durations. Compare integer minutes before constructing a timedelta.
    duration_minutes = event.duration_minutes
    lookback_start = range_start
    if duration_minutes is not None:
        lookback_start = _UTC_MIN
        if duration_minutes <= (range_start - _UTC_MIN) // _MINUTE:
            lookback_start = range_start - duration_minutes * _MINUTE
    earliest_start = max(lookback_start, event.start_time)
    if earliest_start >= range_end:
        return []

    last_date = date.fromordinal(min(date.max.toordinal(), range_end.date().toordinal() + 1))
    occurrences = []
    for candidate, start in _visible_starts(event, earliest_start, last_date):
        if start >= range_end:
            continue
        occurrence = _occurrence_at(event, candidate, start)
        if occurrence.end_time is None or occurrence.end_time > range_start:
            occurrences.append(occurrence)
    occurrences.sort(key=lambda occurrence: occurrence.start_time)
    return occurrences


def get_next_occurrence(event: EventPublic, at_or_after: datetime) -> EventOccurrence | None:
    """Find the next start without requiring the event to fit a calendar-sized window."""
    for candidate, start in _visible_starts(event, max(at_or_after, event.start_time), date.max):
        return _occurrence_at(event, candidate, start)
    return None


def _visible_starts(
    event: EventPublic, earliest_start: datetime, last_date: date,
) -> Iterator[tuple[date, datetime]]:
    # A local date can be one day either side of the UTC date, including during an offset change.
    first_date = date.fromordinal(max(1, earliest_start.date().toordinal() - 1))
    local_start = event.start_time.astimezone(ZoneInfo(event.timezone))
    exclusions = set(event.exceptions)
    candidates = _scheduled_dates(event.repetition, local_start.date(), first_date, last_date)
    for count, candidate in enumerate(candidates, start=1):
        if count > MAX_CANDIDATES:
            raise ValueError(f"occurrence calculation exceeds {MAX_CANDIDATES:,} candidates for one event")
        if candidate is None or candidate in exclusions:
            continue
        start = _start_on_date(event.start_time, local_start, candidate)
        if start is not None and start >= earliest_start:
            yield candidate, start


def _occurrence_at(event: EventPublic, candidate: date, start: datetime) -> EventOccurrence:
    duration = event.duration_minutes
    if duration is None:
        return EventOccurrence(event.id, candidate, start, None)
    if duration > (_UTC_MAX - start) // _MINUTE:
        raise ValueError("occurrence end time is outside the supported datetime range")
    return EventOccurrence(event.id, candidate, start, start + duration * _MINUTE)


def is_occurrence_date(event: EventPublic, occurrence_date: date) -> bool:
    """Check the underlying schedule, including dates that have been excluded."""
    local_start = event.start_time.astimezone(ZoneInfo(event.timezone))
    candidates = _scheduled_dates(event.repetition, local_start.date(), occurrence_date, occurrence_date)
    return any(
        candidate is not None and _start_on_date(event.start_time, local_start, candidate) is not None
        for candidate in candidates
    )


def _start_on_date(original_start: datetime, local_start: datetime, day: date) -> datetime | None:
    if day == local_start.date():
        return original_start

    wall_time = datetime.combine(day, local_start.time())
    try:
        # A nonexistent wall time changes when converted to UTC and back. Fold 0 selects the first overlap.
        start = wall_time.replace(tzinfo=local_start.tzinfo, fold=0).astimezone(timezone.utc)
        round_trip = start.astimezone(local_start.tzinfo).replace(tzinfo=None)
    except OverflowError:
        # The local date can be valid even when its UTC instant lies beyond Python's datetime bounds.
        return None
    if round_trip == wall_time and start >= original_start:
        return start
    return None


def _interval_steps(anchor: int, first: int, last: int, interval: int) -> range:
    # Round up to the first step in the window so old series do not need to be replayed.
    first_step = (first - anchor + interval - 1) // interval
    return range(anchor + first_step * interval, last + 1, interval)


def _scheduled_dates(
    rule: EventRepetition | None, anchor: date, first: date, last: date,
) -> Iterator[date | None]:
    first = max(first, anchor)
    if rule is not None and rule.until is not None:
        last = min(last, rule.until)
    if first > last:
        return
    if rule is None:
        if first == anchor:
            yield anchor
        return

    first_day, last_day = first.toordinal(), last.toordinal()
    if rule.repetition_type == RepetitionTypesEnum.daily:
        for day in _interval_steps(anchor.toordinal(), first_day, last_day, rule.interval):
            yield date.fromordinal(day)
    elif rule.repetition_type == RepetitionTypesEnum.weekly:
        anchor_monday = anchor.toordinal() - anchor.weekday()
        first_monday = first_day - first.weekday()
        weekdays = [index for index, weekday in enumerate(WeekdayEnum) if weekday in rule.target_day]
        for monday in _interval_steps(anchor_monday, first_monday, last_day, 7 * rule.interval):
            for weekday in weekdays:
                day = monday + weekday
                if first_day <= day <= last_day:
                    yield date.fromordinal(day)
    else:
        # A zero-based month index preserves the anchor across invalid dates. Yearly rules step by whole years.
        anchor_month = (anchor.year - 1) * 12 + anchor.month - 1
        first_month = (first.year - 1) * 12 + first.month - 1
        last_month = (last.year - 1) * 12 + last.month - 1
        interval = rule.interval * 12 if rule.repetition_type == RepetitionTypesEnum.yearly else rule.interval
        for month_index in _interval_steps(anchor_month, first_month, last_month, interval):
            year, month = divmod(month_index, 12)
            try:
                candidate = date(year + 1, month + 1, anchor.day)
            except ValueError:
                # Count the scheduled slot toward the work limit even when the calendar day is invalid.
                yield None
                continue
            if first <= candidate <= last:
                yield candidate
