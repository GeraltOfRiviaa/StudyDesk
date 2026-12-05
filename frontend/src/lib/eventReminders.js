export const MAX_EVENT_REMINDERS = 5
export const MAX_REMINDER_MINUTES = 40320
export const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE
export const REMINDER_REFRESH = 5 * MINUTE

export function reminderBounds(now) {
    // Include the end tick because the occurrence endpoint's upper bound is exclusive.
    return [now - DAY, now + MAX_REMINDER_MINUTES * MINUTE + REMINDER_REFRESH + 1]
}

function occurrenceKey(item) {
    return JSON.stringify([item.event_id, Date.parse(item.start_time)])
}

async function exceedsRangeLimit(error) {
    if (!(error instanceof Response) || error.status !== 422) return false
    const body = await error.clone().json().catch(() => null)
    return typeof body?.detail === "string" && /^(Range (matches|expands to) more than |occurrence calculation exceeds )/.test(body.detail)
}

export async function loadReminderOccurrences(loadPage, now, signal) {
    let requests = 0
    const items = new Map()

    async function readRange(start, end) {
        const rangeStart = new Date(start).toISOString()
        const rangeEnd = new Date(end).toISOString()
        const seen = new Set()
        let cursor
        try {
            do {
                signal.throwIfAborted()
                if (++requests > 100) throw new Error("Reminder occurrence request limit reached")
                const page = await loadPage({ rangeStart, rangeEnd, cursor, signal })
                signal.throwIfAborted()
                for (const item of page.items) {
                    const time = Date.parse(item.start_time)
                    // The API includes overlaps. A reminder depends only on the occurrence's start.
                    if (time >= start && time < end) items.set(occurrenceKey(item), item)
                }
                if (!page.hasMore) break
                cursor = page.cursor
                if (!cursor || seen.has(cursor)) throw new Error("Invalid reminder occurrence cursor")
                seen.add(cursor)
            } while (cursor)
        } catch (error) {
            const middle = Math.floor(start + (end - start) / 2)
            if (middle - start < DAY || !await exceedsRangeLimit(error)) throw error
            // Replace partial parent pages with both complete child windows.
            for (const [key, item] of items) {
                const time = Date.parse(item.start_time)
                if (time >= start && time < end) items.delete(key)
            }
            await readRange(start, middle)
            await readRange(middle, end)
        }
    }

    await readRange(...reminderBounds(now))
    return [...items.values()]
}

export function occurrenceReminders(occurrences) {
    const reminders = new Map()
    for (const event of occurrences) {
        const start = Date.parse(event.start_time)
        if (!event.event_id || !Number.isFinite(start) || !Array.isArray(event.reminders)) continue
        for (const offset of event.reminders) {
            if (!Number.isInteger(offset) || offset < 0 || offset > MAX_REMINDER_MINUTES) continue
            const due = start - offset * MINUTE
            // A title or timezone-label edit leaves the same occurrence instant and reminder identity.
            const id = JSON.stringify([event.event_id, start, offset, due])
            reminders.set(id, { id, event, start, due, offset })
        }
    }
    return [...reminders.values()].sort((first, second) => first.due - second.due || first.id.localeCompare(second.id))
}

export function describeIndividualReminder({ start, due }, now, deliveredAt = now) {
    const difference = start - now
    const elapsed = Math.abs(difference)
    let relative
    if (elapsed < MINUTE) {
        relative = difference > 0 ? "Starts in less than a minute" : difference < 0 ? "Started just now" : "Starts now"
    } else {
        const [unit, size] = elapsed >= DAY ? ["day", DAY] : elapsed >= 60 * MINUTE ? ["hour", 60 * MINUTE] : ["minute", MINUTE]
        const amount = elapsed / size
        const count = difference < 0 ? Math.floor(amount) : unit === "minute" ? Math.ceil(amount) : Math.round(amount)
        const time = `${count} ${unit}${count === 1 ? "" : "s"}`
        relative = difference > 0 ? `Starts in ${time}` : `Started ${time} ago`
    }
    return deliveredAt - due > MINUTE ? `Missed reminder. ${relative}` : relative
}

export function describeReminders(reminders, now) {
    const missed = reminders.filter(reminder => now - reminder.due > MINUTE).length
    if (reminders.length > 1) {
        const titles = [...new Set(reminders.map(({ event }) => event.title))]
        const names = titles.slice(0, 3).join(", ") + (titles.length > 3 ? ` and ${titles.length - 3} more` : "")
        return {
            title: missed === reminders.length ? `${missed} missed reminders` : `${reminders.length} Event reminders`,
            description: `${reminders.length - missed} due, ${missed} missed. ${names}`,
        }
    }
    const reminder = reminders[0]
    const { event, start, due } = reminder
    return {
        title: event.title,
        description: describeIndividualReminder(reminder, now),
        eventId: event.event_id,
        start, due,
    }
}
