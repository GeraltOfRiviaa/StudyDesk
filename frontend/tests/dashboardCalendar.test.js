import assert from "node:assert/strict"
import { test } from "node:test"
import { calendarMonth, eligibleEventDate, groupCalendarOccurrences, loadCalendarMonth } from "../src/lib/dashboardCalendar.js"
import { OccurrenceRequestLimit } from "../src/lib/occurrencePages.js"

const zone = "Europe/Prague"
const march = calendarMonth("2026-03-01", zone)
const filters = () => ({ tags: ["first", "second"], match: "exact", signal: new AbortController().signal })
const page = (items = [], cursor) => ({ items, hasMore: !!cursor, cursor })
const occurrence = (event_id, start_time, end_time = null) => ({ event_id, start_time, end_time })
const density = () => Response.json({ detail: "Range matches more than 250 candidate events" }, { status: 422 })

test("builds four-, five- and six-week months with timezone-aware UTC midnight boundaries", () => {
    assert.equal(calendarMonth("2021-02-01", zone).weeks, 4)
    assert.equal(calendarMonth("2026-02-01", zone).weeks, 5)
    assert.equal(march.weeks, 6)
    assert.equal(march.boundaries[0].toString(), "2026-02-28T23:00:00Z")
    assert.equal(march.boundaries.at(-1).toString(), "2026-03-31T22:00:00Z")
    assert.equal(march.days[28].end.epochMilliseconds - march.days[28].start.epochMilliseconds, 23 * 3_600_000)
    const fall = calendarMonth("2026-10-01", zone)
    assert.equal(fall.days[24].end.epochMilliseconds - fall.days[24].start.epochMilliseconds, 25 * 3_600_000)
    assert.equal(calendarMonth("2026-12-01", "UTC").boundaries.at(-1).toString(), "2027-01-01T00:00:00Z")
    assert.equal(calendarMonth("0001-01-01", "Asia/Tokyo").boundaries[0].toString(), "0001-01-01T00:00:00Z")
    assert.equal(calendarMonth("9999-12-01", "America/New_York").boundaries.at(-1).toString(), "9999-12-31T23:59:59.999999Z")
})

test("groups server occurrences by local overlaps, including points, daylight changes and midnight endings", () => {
    const rows = [
        occurrence("midnight point", "2026-03-29T22:00:00Z"),
        occurrence("span", "2026-03-28T22:00:00Z", "2026-03-29T22:00:00Z"),
        occurrence("before month", "2026-02-25T00:00:00Z", "2026-03-01T23:00:00Z"),
        occurrence("other zone point", "2026-03-29T22:30:00Z"),
        occurrence("starts at exclusive end", "2026-03-31T22:00:00Z"),
    ]
    const grouped = groupCalendarOccurrences(march.days, rows)
    const ids = date => grouped.get(date).occurrences.map(entry => entry.item.event_id)
    assert.deepEqual(ids("2026-03-01"), ["before month"])
    assert.deepEqual(ids("2026-03-02"), [])
    assert.deepEqual(ids("2026-03-28"), ["span"])
    assert.deepEqual(ids("2026-03-29"), ["span"])
    assert.deepEqual(ids("2026-03-30"), ["midnight point", "other zone point"])
    assert.deepEqual(ids("2026-03-31"), [])
    assert.equal(eligibleEventDate("2026-03-29", "2026-03-01", "2026-03-29"), "2026-03-29")
    assert.equal(eligibleEventDate("2026-03-28", "2026-03-01", "2026-03-29"), undefined)
    assert.equal(eligibleEventDate("2026-04-02", "2026-03-01", "2026-03-29"), undefined)
})

test("follows every cursor and replaces partial dense windows with deduplicated child results", async () => {
    const options = filters()
    const calls = []
    const span = occurrence("span", "2026-02-28T20:00:00Z", "2026-04-01T00:00:00Z")
    const rows = await loadCalendarMonth(async input => {
        calls.push(input)
        if (calls.length === 1) return page([occurrence("discarded", "2026-03-01T00:00:00Z")], "more")
        if (calls.length === 2) throw density()
        if (calls.length === 3) return page([span], "child")
        if (calls.length === 4) return page([occurrence("series", "2026-03-02T00:00:00Z")])
        return page([span, occurrence("series", "2026-03-30T00:00:00Z")])
    }, march, options)
    assert.deepEqual(calls.map(call => call.cursor), [undefined, "more", undefined, "child", undefined])
    assert.equal(calls[2].rangeEnd, calls[4].rangeStart)
    assert.equal(calls[0].rangeStart, calls[2].rangeStart)
    assert.equal(calls[0].rangeEnd, calls[4].rangeEnd)
    assert.ok(calls.every(call => call.match === options.match && call.tags === options.tags && call.signal === options.signal))
    assert.deepEqual(rows.map(row => row.event_id), ["span", "series", "series"])
})

test("permits a complete 100-request scan and applies one budget to failed parent and child requests", async () => {
    let attempts = 0
    const scan = unfinished => {
        attempts = 0
        let leftEnd
        return loadCalendarMonth(async ({ rangeEnd }) => {
            if (++attempts === 1) throw density()
            leftEnd ??= rangeEnd
            if (rangeEnd === leftEnd) return page([], attempts < 99 ? String(attempts) : undefined)
            return page([], unfinished ? "still more" : undefined)
        }, march, filters())
    }
    await assert.rejects(scan(true), OccurrenceRequestLimit)
    assert.equal(attempts, 100)
    assert.deepEqual(await scan(false), [])
    assert.equal(attempts, 100)
})

test("rejects broken cursor chains and never publishes an aborted scan", async () => {
    await assert.rejects(loadCalendarMonth(async () => page([], "repeat"), march, filters()), /cursor/)
    await assert.rejects(loadCalendarMonth(async () => ({ items: [], hasMore: true }), march, filters()), /cursor/)
    const controller = new AbortController()
    let count = 0
    await assert.rejects(loadCalendarMonth(async () => {
        count++
        controller.abort()
        return page([], "pending")
    }, march, { ...filters(), signal: controller.signal }), { name: "AbortError" })
    assert.equal(count, 1)
})
