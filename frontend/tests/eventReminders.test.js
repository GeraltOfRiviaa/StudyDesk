import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import { QueryClient } from "@tanstack/react-query"
import { DAY, MINUTE, REMINDER_REFRESH, describeIndividualReminder, describeReminders, loadReminderOccurrences, occurrenceReminders, reminderBounds } from "../src/lib/eventReminders.js"
import { createReminderLedger, reminderLedgerKey } from "../src/lib/reminderLedger.js"
import { bulkDeleteMutationKey, eventScheduleMutationKey, startReminderMonitor } from "../src/lib/reminderMonitor.js"

const start = Date.parse("2026-03-29T01:00:00Z")
const iso = time => new Date(time).toISOString()
const occurrence = (id, time, offsets = [0], extra = {}) => ({
    event_id: id, title: id, start_time: iso(time), end_time: null, reminders: offsets, timezone: "Europe/Prague", ...extra,
})
const page = (items, cursor) => ({ items, hasMore: !!cursor, cursor })

test("schedules one-time and repeating occurrences using their UTC instants across DST", () => {
    const before = occurrence("Series", start - DAY, [0, 60], { is_repeating: true })
    const after = occurrence("Series", start, [0, 60], { is_repeating: true })
    const once = occurrence("One-time", start + 28 * DAY, [40320, 40321, -1, 0.5])
    const reminders = occurrenceReminders([before, after, once, after])
    assert.deepEqual(reminders.map(({ due }) => due), [start - DAY - 60 * MINUTE, start - DAY, start - 60 * MINUTE, start, start])
    assert.equal(new Set(reminders.map(({ id }) => id)).size, 5)
    const display = input => describeReminders(occurrenceReminders([input]).slice(-1), start).description
    assert.equal(display(before), "Missed reminder. Started 1 day ago")
    assert.equal(display(after), "Starts now")
    assert.equal(describeReminders(occurrenceReminders([once]), start).description, "Starts in 28 days")
    assert.equal(occurrenceReminders([after])[0].id, occurrenceReminders([{ ...after, title: "Edited", timezone: "UTC" }])[0].id)
    assert.notEqual(occurrenceReminders([after])[0].id, occurrenceReminders([{ ...after, start_time: iso(start + MINUTE) }])[0].id)
    assert.deepEqual(reminderBounds(start), [start - DAY, start + 28 * DAY + REMINDER_REFRESH + 1])
})

test("relative reminder labels cross the start without changing the original delivery status", () => {
    const reminder = { start, due: start - 25 * MINUTE }
    assert.equal(describeIndividualReminder(reminder, reminder.due), "Starts in 25 minutes")
    assert.equal(describeIndividualReminder(reminder, start - DAY - MINUTE), "Starts in 1 day")
    assert.equal(describeIndividualReminder(reminder, start - 500, reminder.due), "Starts in less than a minute")
    assert.equal(describeIndividualReminder(reminder, start + 500, reminder.due), "Started just now")
    assert.equal(describeIndividualReminder(reminder, start + 10 * MINUTE, reminder.due), "Started 10 minutes ago")
    assert.equal(describeIndividualReminder(reminder, start + 10 * MINUTE, start), "Missed reminder. Started 10 minutes ago")
})

test("reads every occurrence page and splits documented oversized ranges without keeping partial or overlapping records", async () => {
    const signal = new AbortController().signal
    const [rangeStart, rangeEnd] = reminderBounds(start)
    const calls = []
    const items = await loadReminderOccurrences(async options => {
        calls.push(options)
        assert.equal(options.signal, signal)
        if (options.rangeStart === iso(rangeStart) && options.rangeEnd === iso(rangeEnd)) {
            if (!options.cursor) return page([occurrence("stale", start)], "retry")
            throw Response.json({ detail: "Range matches more than 250 candidate events" }, { status: 422 })
        }
        if (options.rangeStart === iso(rangeStart)) return page([occurrence("left", start)])
        if (!options.cursor) return page([occurrence("left", start), occurrence("right", start + 28 * DAY)], "second")
        return page([occurrence("right", start + 28 * DAY), occurrence("last", rangeEnd - 1)])
    }, start, signal)
    assert.deepEqual(calls.map(call => call.cursor), [undefined, "retry", undefined, undefined, "second"])
    assert.equal(calls[2].rangeEnd, calls[3].rangeStart)
    assert.deepEqual(items.map(item => item.event_id), ["left", "right", "last"])
})

test("rejects incomplete pagination, dense windows, and unrelated API errors", async () => {
    const signal = new AbortController().signal
    await assert.rejects(loadReminderOccurrences(async () => page([], "loop"), start, signal), /cursor/)
    await assert.rejects(loadReminderOccurrences(async () => ({ items: [], hasMore: true }), start, signal), /cursor/)
    let cursor = 0
    await assert.rejects(loadReminderOccurrences(async () => page([], String(++cursor)), start, signal), /request limit/)
    assert.equal(cursor, 100)
    for (const [detail, calls] of [["occurrence calculation exceeds 10,000 candidates", 5], ["Invalid range", 1]]) {
        let attempts = 0
        const error = Response.json({ detail }, { status: 422 })
        await assert.rejects(loadReminderOccurrences(async () => { attempts++; throw error }, start, signal), thrown => thrown === error)
        assert.equal(attempts, calls)
    }
})

function makeStorage() {
    const items = new Map()
    return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }
}

test("persists only per-owner identities and prunes delivery history older than seven days", () => {
    const storage = makeStorage()
    const ledger = createReminderLedger("owner", () => storage)
    ledger.record([{ id: "expired" }], start - 8 * DAY)
    ledger.record([{ id: "recent" }], start)
    const reopened = createReminderLedger("owner", () => storage)
    assert.deepEqual([...reopened.read(start)], [["recent", start]])
    assert.equal(storage.getItem(reminderLedgerKey("owner")), JSON.stringify([["recent", start]]))
    assert.equal(createReminderLedger("other", () => storage).read(start).size, 0)
    const blocked = createReminderLedger("owner", () => { throw new Error("Storage blocked") })
    blocked.record([{ id: "memory" }], start)
    assert.equal(blocked.read(start).has("memory"), true)
})

// Move wall time and elapsed time independently to exercise sleep and clock corrections.
function fakeWindow(storage) {
    const page = Object.assign(new EventTarget(), { localStorage: storage })
    const timers = new Map()
    let time = start, elapsed = 0, id = 0
    page.setTimeout = (run, delay) => { timers.set(++id, { run, at: elapsed + delay }); return id }
    page.clearTimeout = id => timers.delete(id)
    async function advance(ms) {
        const end = elapsed + ms
        for (;;) {
            await setImmediate()
            const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
            if (!next) break
            const [id, timer] = next
            timers.delete(id)
            time += timer.at - elapsed
            elapsed = timer.at
            timer.run()
        }
        time += end - elapsed
        elapsed = end
    }
    return { page, advance, now: () => time, monotonic: () => elapsed, jump: ms => { time += ms }, timers }
}

function makeMonitor(t, options = {}) {
    const storage = options.storage ?? makeStorage()
    const clock = fakeWindow(storage)
    const view = Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => true })
    const browser = { onLine: true, locks: options.locks }
    const client = new QueryClient()
    const controller = new AbortController()
    const session = { userId: options.userId ?? "owner", version: 1, signal: controller.signal }
    const deliveries = []
    const fixture = {
        storage, clock, view, browser, client, session, deliveries, controller, requests: [],
        items: [], owner: session.userId, revision: 0,
    }
    const stop = startReminderMonitor({
        session, queryClient: client, page: clock.page, view, browser,
        now: clock.now, monotonic: clock.monotonic, readRevision: () => fixture.revision,
        verifyOwner: async userId => { if (fixture.owner !== userId) throw new Error("Owner changed") },
        loadPage: params => {
            fixture.requests.push(params)
            return fixture.load ? fixture.load(params) : Promise.resolve(page(fixture.items))
        },
        present: (details, callbacks) => {
            deliveries.push(details)
            fixture.toast = callbacks
            callbacks.signal.addEventListener("abort", callbacks.onClose, { once: true })
            return fixture.present ? fixture.present(callbacks) : Promise.resolve(callbacks.onPresented())
        },
    })
    t.after(() => { stop(); client.clear() })
    return { ...fixture, state: fixture, stop }
}

test("schedules a future due tick and cancels all monitoring on session abort", async t => {
    const { state, clock, controller, deliveries, requests } = makeMonitor(t)
    state.items = [occurrence("scheduled", start + MINUTE)]
    await clock.advance(MINUTE - 1)
    assert.equal(requests.length, 1)
    assert.equal(deliveries.length, 0)
    await clock.advance(1)
    assert.equal(requests.length, 2)
    assert.equal(deliveries[0].title, "scheduled")
    assert.equal(deliveries[0].description, "Starts now")
    controller.abort()
    assert.equal(state.toast.signal.aborted, true)
    assert.equal(clock.timers.size, 0)
    clock.page.dispatchEvent(new Event("focus"))
    await clock.advance(REMINDER_REFRESH)
    assert.equal(requests.length, 2)
})

test("groups missed reminders, respects the past window, and deduplicates on reopening or repeated pages", async t => {
    const first = makeMonitor(t)
    const items = [occurrence("old", start - DAY - 1), occurrence("one", start - DAY),
        occurrence("two", start - 2 * MINUTE), occurrence("three", start), occurrence("three", start)]
    first.state.items = items
    await first.clock.advance(0)
    assert.deepEqual(first.deliveries, [{ title: "3 Event reminders", description: "1 due, 2 missed. one, two, three" }])
    first.stop()
    const reopened = makeMonitor(t, { storage: first.storage })
    reopened.state.items = items
    await reopened.clock.advance(0)
    assert.deepEqual(reopened.deliveries, [])
    const otherOwner = makeMonitor(t, { storage: first.storage, userId: "another" })
    otherOwner.state.items = items
    await otherOwner.clock.advance(0)
    assert.equal(otherOwner.deliveries.length, 1)
})

test("presents two due reminders individually and retries a toast that was never visible", async t => {
    const { state, clock, deliveries, storage } = makeMonitor(t)
    state.items = [occurrence("a", start), occurrence("b", start)]
    state.present = callbacks => { callbacks.onClose(); return Promise.resolve(false) }
    await clock.advance(0)
    assert.equal(storage.getItem(reminderLedgerKey("owner")), null)
    state.present = undefined
    await clock.advance(30_000)
    assert.deepEqual(deliveries.map(item => item.title), ["a", "a"])
    state.toast.onClose()
    await clock.advance(0)
    assert.deepEqual(deliveries.map(item => item.title), ["a", "a", "b"])
})

test("a second tab rechecks the ledger inside the delivery lock", async t => {
    let held = false
    const locks = { async request(_key, _options, callback) {
        if (held) return callback(null)
        held = true
        try { return await callback({}) }
        finally { held = false }
    } }
    const first = makeMonitor(t, { locks })
    const second = makeMonitor(t, { locks, storage: first.storage })
    first.state.items = second.state.items = [occurrence("shared", start)]
    let reveal
    first.state.present = callbacks => new Promise(resolve => { reveal = () => resolve(callbacks.onPresented()) })
    await first.clock.advance(0)
    await second.clock.advance(0)
    assert.equal(second.deliveries.length, 0)
    reveal()
    await second.clock.advance(30_000)
    assert.equal(second.deliveries.length, 0)
    assert.equal(first.deliveries.length, 1)
})

test("rechecks API state after Event edits, exclusion, restoration and mixed bulk deletion", async t => {
    const { state, clock, client, session, deliveries, requests } = makeMonitor(t)
    const editKey = eventScheduleMutationKey(session)
    const execute = (mutationKey, mutationFn, variables) => client.getMutationCache().build(client, { mutationKey, mutationFn }).execute(variables)
    const change = mutationFn => execute(editKey, mutationFn)
    let release
    state.load = () => new Promise(resolve => { release = resolve })
    await clock.advance(0)
    const old = occurrence("old schedule", start)
    let finishWrite
    const edit = change(() => new Promise(resolve => { finishWrite = resolve }))
    await clock.advance(0)
    assert.equal(requests[0].signal.aborted, true)
    release(page([old]))
    assert.equal(requests.length, 1)
    state.load = undefined
    const updated = occurrence("edited series", start + MINUTE, [0], { is_repeating: true })
    state.items = [updated]
    finishWrite()
    await edit
    await clock.advance(0)
    assert.equal(deliveries.length, 0)
    await change(async () => { state.items = [] })
    await clock.advance(MINUTE)
    assert.equal(deliveries.length, 0)
    // An uncertain restore still triggers fresh readback after settlement.
    await assert.rejects(change(async () => { state.items = [updated]; throw new Error("Lost response") }), /Lost response/)
    await clock.advance(0)
    assert.equal(deliveries[0].title, "edited series")
    await execute(bulkDeleteMutationKey(session), async () => { state.items = [] }, { items: [{ type: "note" }, { type: "event" }] })
    assert.equal(state.toast.signal.aborted, true)
    await clock.advance(0)
    await clock.advance(REMINDER_REFRESH)
    assert.equal(deliveries.length, 1)
})

test("recovers after API errors, offline periods, inactive tabs, and clock jumps", async t => {
    const { state, clock, view, browser, requests, deliveries } = makeMonitor(t)
    state.load = async () => { throw new Error("Unavailable") }
    await clock.advance(29_999)
    assert.equal(requests.length, 1)
    await clock.advance(1)
    assert.equal(requests.length, 2)
    assert.equal(deliveries.length, 0)
    browser.onLine = false
    clock.page.dispatchEvent(new Event("offline"))
    await clock.advance(REMINDER_REFRESH)
    assert.equal(requests.length, 2)
    state.load = undefined
    state.items = [occurrence("wake", clock.now() + 2 * MINUTE)]
    browser.onLine = true
    clock.page.dispatchEvent(new Event("online"))
    await clock.advance(0)
    view.visibilityState = "hidden"
    view.dispatchEvent(new Event("visibilitychange"))
    await clock.advance(3 * MINUTE + 1)
    assert.equal(requests.length, 3)
    view.visibilityState = "visible"
    view.dispatchEvent(new Event("visibilitychange"))
    await clock.advance(0)
    assert.match(deliveries[0].description, /Missed reminder/)
    state.toast.onClose()
    state.items.push(occurrence("clock correction", clock.now() + 2 * MINUTE))
    clock.jump(3 * MINUTE)
    await clock.advance(MINUTE)
    assert.match(deliveries[1].description, /Missed reminder/)
})

test("discards results if the account or auth revision changes during pagination", async t => {
    const { state, clock, deliveries, storage } = makeMonitor(t)
    state.load = async () => {
        state.owner = "other"
        return page([occurrence("private", start)])
    }
    await clock.advance(0)
    assert.equal(deliveries.length, 0)
    state.owner = "owner"
    state.load = async () => { state.revision++; return page([occurrence("private", start)]) }
    await clock.advance(30_000)
    assert.equal(deliveries.length, 0)
    assert.equal(storage.getItem(reminderLedgerKey("owner")), null)
})
