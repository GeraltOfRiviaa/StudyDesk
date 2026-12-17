import i18n from "../i18n/index.js"
import { formatRelativeTime } from "../i18n/regional.js"
import { loadOccurrenceWindows } from "./occurrencePages.js"

export const MAX_EVENT_REMINDERS = 5
export const MAX_REMINDER_MINUTES = 40320
export const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE
export const REMINDER_REFRESH = 5 * MINUTE
export const REMINDER_PRESETS = [[0, "At event start"], [5, "5 minutes before"], [15, "15 minutes before"],
    [30, "30 minutes before"], [60, "1 hour before"], [1440, "1 day before"]]
export function reminderLabel(value) {
    if (value === 0 || value === 60 || value === 1440) return i18n.t(`events:reminder_${value}`)
    return i18n.t("events:minutesBefore", { count: value })
}

export function reminderBounds(now) {
    // Include the end tick because the occurrence endpoint's upper bound is exclusive.
    return [now - DAY, now + MAX_REMINDER_MINUTES * MINUTE + REMINDER_REFRESH + 1]
}
function occurrenceKey(item) {
    return JSON.stringify([item.event_id, Date.parse(item.start_time)])
}

export function loadReminderOccurrences(loadPage, now, signal) {
    const window = (start, end) => ({
        start, end, rangeStart: new Date(start).toISOString(), rangeEnd: new Date(end).toISOString(),
    })
    return loadOccurrenceWindows(loadPage, window(...reminderBounds(now)), {
        signal,
        key: occurrenceKey,
        keep(item, { start, end }) {
            // The API includes overlaps. A reminder depends only on the occurrence's start.
            const time = Date.parse(item.start_time)
            return time >= start && time < end
        },
        split({ start, end }) {
            const middle = Math.floor(start + (end - start) / 2)
            return middle - start >= DAY ? [window(start, middle), window(middle, end)] : null
        },
    })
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
        relative = i18n.t(difference > 0 ? "events:startsSoon" : difference < 0 ? "events:startedNow" : "events:startsNow")
    } else {
        const [unit, size] = elapsed >= DAY ? ["day", DAY] : elapsed >= 60 * MINUTE ? ["hour", 60 * MINUTE] : ["minute", MINUTE]
        const amount = elapsed / size
        const count = difference < 0 ? Math.floor(amount) : unit === "minute" ? Math.ceil(amount) : Math.round(amount)
        const time = formatRelativeTime(difference > 0 ? count : -count, unit)
        relative = i18n.t(difference > 0 ? "events:startsIn" : "events:startedAgo", { time })
    }
    return deliveredAt - due > MINUTE ? i18n.t("events:missedReminder", { relative }) : relative
}

export function describeReminders(reminders, now) {
    const missed = reminders.filter(reminder => now - reminder.due > MINUTE).length
    if (reminders.length > 1) {
        const titles = [...new Set(reminders.map(({ event }) => event.title))]
        const names = titles.slice(0, 3).join(", ") + (titles.length > 3 ? i18n.t("events:moreReminderNames", { count: titles.length - 3 }) : "")
        return {
            title: missed === reminders.length ? i18n.t("events:missedReminders", { count: missed })
                : i18n.t("events:groupedReminders", { count: reminders.length }),
            description: i18n.t("events:groupedDescription", { due: reminders.length - missed, missed, names }),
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
