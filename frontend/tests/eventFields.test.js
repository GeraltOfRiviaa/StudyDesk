import assert from "node:assert/strict"
import { test } from "node:test"
import { Temporal } from "@js-temporal/polyfill"
import {
    durationParts, durationTotal, eventDefaults, eventEnd, eventFormSchema, formatLocalDate, isLocalDate,
    localEventStart, prepareEventWrite, remainingEventPatch, repetitionSummary, resolveEventStart,
} from "../src/lib/eventFields.js"

const now = Temporal.Instant.from("2026-01-01T00:00:00Z")
const tags = ["000000000000000000000001", "000000000000000000000002"]
const draft = overrides => ({ ...eventDefaults(), title: "Study group", date: "2027-06-30", time: "10:15", timezone: "Europe/Prague", ...overrides })
const persisted = {
    title: "Study group", description: null, start_time: "2025-10-26T01:30:00Z", timezone: "Europe/Prague",
    duration_minutes: 60, repetition: null, reminders: [0, 15], exceptions: [], tags,
}

test("validates required fields and preserves the exact order of Event tags", () => {
    const invalid = prepareEventWrite(draft({ title: " ", description: "😀".repeat(601), date: "", time: "", timezone: "+02:00" }), { now })
    assert.deepEqual(Object.keys(invalid.errors), ["title", "description", "timezone", "date", "time"])
    const { data } = prepareEventWrite(draft({ tags: [...tags].reverse() }), { now })
    assert.deepEqual(data.tags, [...tags].reverse())
    assert.equal(data.start_time, "2027-06-30T08:15:00Z")
    assert.equal(data.description, null)
    assert.equal(data.duration_minutes, 60)
    const edited = prepareEventWrite({ ...eventDefaults(persisted), tags: [...tags].reverse() }, { saved: persisted, now })
    assert.deepEqual(edited.data, { tags: [...tags].reverse() })
    assert.equal(eventFormSchema(() => ({ now })).safeParse(draft({ title: "" })).success, false)
})

test("rejects nonexistent DST times, chooses the earlier fold, and keeps a stored later fold", () => {
    const timezone = "Europe/Prague"
    assert.throws(() => resolveEventStart({ date: "2026-03-29", time: "02:30", timezone }), /does not exist/)
    assert.equal(resolveEventStart({ date: "2026-10-25", time: "02:30", timezone }).toString(), "2026-10-25T00:30:00Z")
    const original = "2026-10-25T01:30:21.123Z"
    const fields = { ...localEventStart(original, timezone), timezone }
    assert.equal(resolveEventStart(fields, original).toString(), original)
    const inUtc = { ...localEventStart(original, "UTC"), timezone: "UTC" }
    assert.equal(inUtc.time, "01:30:21.123")
    assert.equal(resolveEventStart(inUtc, original).toString(), original)
    assert.equal(isLocalDate("2027-02-29"), false)
    assert.equal(isLocalDate("2028-02-29"), true)
    assert.equal(isLocalDate("0000-01-01"), false)
})

test("permits historical edits and timezone-only changes while rejecting a changed past start", () => {
    const fields = eventDefaults(persisted)
    assert.equal(fields.time, "02:30:00")
    assert.deepEqual(prepareEventWrite({ ...fields, title: "Revised" }, { saved: persisted, now }).data, { title: "Revised" })
    const changedZone = { ...fields, ...localEventStart(persisted.start_time, "America/New_York"), timezone: "America/New_York" }
    assert.deepEqual(prepareEventWrite(changedZone, { saved: persisted, now }).data, { timezone: "America/New_York" })
    assert.match(prepareEventWrite({ ...fields, time: "09:00" }, { saved: persisted, now }).errors.time, /changed start/)
    assert.match(prepareEventWrite(fields, { now }).errors.time, /past/)
    assert.deepEqual(remainingEventPatch({ title: persisted.title, start_time: "2025-10-26T01:30:00.000Z" }, persisted), {})
})

test("combines numeric duration fields and calculates actual elapsed time across DST", () => {
    assert.equal(durationTotal({ days: "1", hours: "2", minutes: "15" }), 1575)
    assert.deepEqual(durationParts(1575), { days: "1", hours: "2", minutes: "15" })
    for (const duration of [
        { days: "0", hours: "24", minutes: "0" }, { days: "0", hours: "0", minutes: "0" },
        { days: "1", hours: "0", minutes: "2.5" }, { days: "9".repeat(20), hours: "0", minutes: "0" },
    ]) assert.equal(durationTotal(duration), null)
    const timezone = "Europe/Prague"
    const spring = resolveEventStart({ date: "2026-03-29", time: "01:30", timezone })
    assert.match(eventEnd(spring, 120, timezone).toString(), /2026-03-29T04:30:00\+02:00/)
    assert.equal(eventEnd(Temporal.Instant.from("9999-12-31T23:59:00Z"), 2, "UTC"), null)
    const huge = { ...persisted, duration_minutes: Number(9223372036854775807n) }
    assert.deepEqual(prepareEventWrite({ ...eventDefaults(huge), title: "Only title" }, { saved: huge, now }).data, { title: "Only title" })
})

test("serializes all frequencies with an inclusive cutoff and sorted weekly day codes", () => {
    for (const type of ["daily", "weekly", "monthly", "yearly"]) {
        const repeat = { enabled: true, type, interval: "2", days: ["we", "mo"], end: "until", until: "2027-06-30" }
        const { data } = prepareEventWrite(draft({ repeat }), { now })
        assert.deepEqual(data.repetition, {
            repetition_type: type, interval: 2, target_day: type === "weekly" ? ["mo", "we"] : [], until: "2027-06-30",
        })
        assert.ok(repetitionSummary(repeat).includes(formatLocalDate(repeat.until)))
    }
    const repeat = { enabled: true, type: "weekly", interval: "366", days: [], end: "until", until: "2027-06-29" }
    assert.deepEqual(Object.keys(prepareEventWrite(draft({ repeat }), { now }).errors), ["interval", "weekdays", "until"])
    assert.match(repetitionSummary({ ...repeat, interval: "1", days: ["mo", "we"], end: "never" }), /every Monday and Wednesday/)
    const monthly = { ...repeat, type: "monthly", interval: "1", end: "never" }
    const { data } = prepareEventWrite(draft({ date: "2027-01-31", repeat: monthly }), { now })
    assert.equal(data.start_time.slice(0, 10), "2027-01-31")
    assert.equal(data.repetition.until, null)
})

test("series patches preserve exclusions through rule changes and clear them on disabling repetition", () => {
    const saved = { ...persisted, repetition: { repetition_type: "weekly", interval: 1, target_day: ["we", "mo"], until: null },
        exceptions: ["2025-11-03"] }
    const defaults = eventDefaults(saved)
    assert.deepEqual(prepareEventWrite(defaults, { saved, now }).data, {})
    const repeat = { ...defaults.repeat, type: "monthly" }
    assert.deepEqual(prepareEventWrite({ ...defaults, repeat }, { saved, now }).data, {
        repetition: { repetition_type: "monthly", interval: 1, target_day: [], until: null },
    })
    assert.deepEqual(prepareEventWrite({ ...defaults, repeat: { ...repeat, enabled: false } }, { saved, now }).data, {
        repetition: null, exceptions: [],
    })
})

test("validates reminder offsets including zero, duplicates, the count cap, and the upper bound", () => {
    const reminders = [0, 5, 15, 60, 40320]
    assert.deepEqual(prepareEventWrite(draft({ reminders }), { now }).data.reminders, reminders)
    for (const invalid of [[0, 0], [1.5], [-1], [40321], [0, 1, 2, 3, 4, 5]]) {
        assert.ok(prepareEventWrite(draft({ reminders: invalid }), { now }).errors.reminders)
    }
})
