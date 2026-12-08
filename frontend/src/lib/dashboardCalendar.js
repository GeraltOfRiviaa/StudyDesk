import { Temporal } from "@js-temporal/polyfill"
import { loadOccurrenceWindows } from "./occurrencePages.js"

const utcMin = Temporal.Instant.from("0001-01-01T00:00:00Z")
const utcMax = Temporal.Instant.from("9999-12-31T23:59:59.999999Z")

function dayStart(day, timezone) {
    const instant = day.toZonedDateTime(timezone).toInstant()
    // The occurrence API uses Python's four-digit UTC year range.
    if (Temporal.Instant.compare(instant, utcMin) < 0) return utcMin
    if (Temporal.Instant.compare(instant, utcMax) > 0) return utcMax
    return instant
}

export function calendarMonth(month, timezone) {
    const first = Temporal.PlainDate.from(month).with({ day: 1 })
    const boundaries = Array.from({ length: first.daysInMonth + 1 }, (_, index) =>
        dayStart(first.add({ days: index }), timezone))
    const days = boundaries.slice(0, -1).map((start, index) => ({
        date: first.add({ days: index }).toString(),
        start, end: boundaries[index + 1], occurrences: [],
    }))
    return { days, boundaries, weeks: Math.ceil((first.dayOfWeek - 1 + days.length) / 7) }
}

export async function loadCalendarMonth(loadPage, { days, boundaries }, { signal, tags, match }) {
    const window = (start, end) => ({
        start, end, rangeStart: boundaries[start].toString(), rangeEnd: boundaries[end].toString(),
    })
    const rows = await loadOccurrenceWindows(options => loadPage({ ...options, tags, match }), window(0, days.length), {
        signal,
        key: item => JSON.stringify([item.event_id, Temporal.Instant.from(item.start_time).toString()]),
        split({ start, end }) {
            if (end - start <= 1) return null
            const middle = Math.floor((start + end) / 2)
            return [window(start, middle), window(middle, end)]
        },
    })
    return rows
}

export function groupCalendarOccurrences(days, rows) {
    const grouped = new Map(days.map(day => [day.date, { ...day, occurrences: [] }]))
    const sorted = rows.map(item => ({
        item,
        start: Temporal.Instant.from(item.start_time),
        end: item.end_time === null ? null : Temporal.Instant.from(item.end_time),
    })).sort((a, b) => Temporal.Instant.compare(a.start, b.start) || a.item.event_id.localeCompare(b.item.event_id))

    for (const occurrence of sorted) {
        const { start, end } = occurrence
        // A duration covers [start, end). A point event only occupies its start date.
        for (const day of grouped.values()) {
            if (start.epochNanoseconds >= day.end.epochNanoseconds) continue
            if (day.start.equals(day.end)) continue
            if ((end ? end.epochNanoseconds > day.start.epochNanoseconds : start.epochNanoseconds >= day.start.epochNanoseconds)) {
                day.occurrences.push(occurrence)
            }
        }
    }
    return grouped
}

export function eligibleEventDate(selected, month, today) {
    return selected && selected.slice(0, 7) === month.slice(0, 7) && selected >= today ? selected : undefined
}
