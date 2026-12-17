import i18n from "../i18n/index.js"
import { isCalendarDate, regionalLocale } from "../i18n/regional.js"
import { Temporal } from "@js-temporal/polyfill"
import * as z from "zod"
import { MAX_EVENT_REMINDERS, MAX_REMINDER_MINUTES } from "./eventReminders.js"

export const MAX_EVENT_EXCLUSIONS = 300
export { MAX_EVENT_REMINDERS, MAX_REMINDER_MINUTES }
export const WEEKDAYS = [
    ["mo", "Monday"], ["tu", "Tuesday"], ["we", "Wednesday"], ["th", "Thursday"],
    ["fr", "Friday"], ["sa", "Saturday"], ["su", "Sunday"],
]
export const FREQUENCIES = { daily: "day", weekly: "week", monthly: "month", yearly: "year" }

const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const wholeNumber = /^\d+$/
const emptyDuration = { days: "", hours: "", minutes: "" }
const weekCodes = WEEKDAYS.map(([code]) => code)

export function browserTimezone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

export function isEventTimezone(value) {
    if (!value || /^[+-]/.test(value)) return false
    try {
        return Boolean(new Intl.DateTimeFormat(undefined, { timeZone: value }).resolvedOptions().timeZone)
    } catch {
        return false
    }
}

export const isLocalDate = isCalendarDate

function supportedYear(year) {
    return year >= 1 && year <= 9999
}

function isStartTime(value) {
    return typeof value === "string" && value.length === 5 && timePattern.test(value)
}

export function localEventStart(start, timezone) {
    const local = Temporal.Instant.from(start).toZonedDateTimeISO(timezone)
    return { date: local.toPlainDate().toString(), time: local.toPlainTime().toString({ smallestUnit: "minute" }) }
}

export function resolveEventStart({ date, time, timezone }, anchor, translate = i18n.t.bind(i18n)) {
    if (!isLocalDate(date)) throw new RangeError(translate("events:invalidStartDate"))
    if (!isStartTime(time)) throw new RangeError(translate("events:invalidClockFormat"))
    let wall = Temporal.PlainDateTime.from(`${date}T${time}`)

    // The text field shows minutes. Keep stored precision when the displayed clock time is unchanged.
    const exact = anchor && Temporal.Instant.from(anchor).toZonedDateTimeISO(timezone)
    const sameMinute = exact && exact.hour === wall.hour && exact.minute === wall.minute
    if (sameMinute && exact.toPlainDate().equals(wall.toPlainDate())) return exact.toInstant()
    if (sameMinute) {
        wall = wall.with({ second: exact.second, millisecond: exact.millisecond, microsecond: exact.microsecond, nanosecond: exact.nanosecond })
    }
    const resolved = wall.toZonedDateTime(timezone, { disambiguation: "earlier" })
    if (!resolved.toPlainDateTime().equals(wall)) throw new RangeError(translate("events:nonexistentTime"))
    const instant = resolved.toInstant()
    if (!supportedYear(instant.toZonedDateTimeISO("UTC").year)) throw new RangeError(translate("events:utcStartRange"))
    return instant
}

export function durationParts(total) {
    if (!Number.isSafeInteger(total) || total < 0) return { ...emptyDuration }
    return { days: String(Math.floor(total / 1440)), hours: String(Math.floor(total % 1440 / 60)), minutes: String(total % 60) }
}

export function durationTotal({ days, hours, minutes }, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
    if ([days, hours, minutes].every(value => value === "")) return null
    const parts = [days, hours, minutes].map(value => value === "" ? 0 : wholeNumber.test(value) ? Number(value) : Number.NaN)
    const [dayCount, hourCount, minuteCount] = parts
    const total = dayCount * 1440 + hourCount * 60 + minuteCount
    if (!Number.isSafeInteger(total) || total < min || total > max || hourCount > 23 || minuteCount > 59) return null
    return total
}

export function eventEnd(start, minutes, timezone) {
    try {
        if (!Number.isSafeInteger(minutes) || minutes < 1) return null
        const end = start.add({ minutes })
        const local = end.toZonedDateTimeISO(timezone)
        return supportedYear(end.toZonedDateTimeISO("UTC").year) && supportedYear(local.year) ? local : null
    } catch {
        return null
    }
}

export function eventDefaults(event, links = []) {
    const timezone = event?.timezone ?? browserTimezone()
    const repetition = event?.repetition
    return {
        title: event?.title ?? "", description: event?.description ?? "", timezone,
        ...(event ? localEventStart(event.start_time, timezone) : { date: "", time: "" }),
        duration: event?.duration_minutes ?? null,
        repeat: {
            enabled: !!repetition, type: repetition?.repetition_type ?? "daily", interval: String(repetition?.interval ?? 1),
            days: repetition?.target_day ?? [], end: repetition?.until ? "until" : "never", until: repetition?.until ?? "",
        },
        reminders: event?.reminders ?? [], tags: event?.tags ?? [], links,
    }
}

function normalizedRepetition(rule) {
    if (!rule) return null
    return {
        repetition_type: rule.repetition_type, interval: rule.interval,
        target_day: weekCodes.filter(day => rule.target_day.includes(day)), until: rule.until ?? null,
    }
}

export function remainingEventPatch(patch, saved) {
    return Object.fromEntries(Object.entries(patch).filter(([field, value]) => {
        if (field === "start_time") return !Temporal.Instant.from(value).equals(Temporal.Instant.from(saved.start_time))
        const previous = field === "repetition" ? normalizedRepetition(saved.repetition)
            : field === "duration_minutes" ? saved.duration_minutes ?? null : saved[field]
        return JSON.stringify(previous) !== JSON.stringify(value)
    }))
}

export function prepareEventWrite(fields, { saved, anchor = saved?.start_time, now = Temporal.Now.instant(), translate = i18n.t.bind(i18n) } = {}) {
    const errors = {}
    const title = fields.title === saved?.title ? fields.title : fields.title.trim()
    const description = fields.description.trim() ? fields.description : null
    if (!title.trim() || Array.from(title).length > 150) errors.title = translate("events:titleLength")
    if (description && Array.from(description).length > 600) errors.description = translate("events:descriptionLength")

    let start
    if (!isEventTimezone(fields.timezone)) errors.timezone = translate("events:invalidTimezone")
    if (!isLocalDate(fields.date)) errors.date = translate("events:invalidStartDate")
    if (!fields.time) errors.time = translate("events:startTimeRequired")
    else if (!isStartTime(fields.time)) errors.time = translate("events:invalidClockFormat")
    if (!errors.timezone && !errors.date && !errors.time) {
        try {
            start = resolveEventStart(fields, anchor, translate)
        } catch (error) {
            errors.time = error.message
        }
    }
    const unchangedStart = !!start && !!saved && start.equals(Temporal.Instant.from(saved.start_time))
    if (start && !unchangedStart && Temporal.Instant.compare(start, now) < 0) {
        errors.time = saved ? translate("events:changedStartPast") : translate("events:newStartPast")
    }

    const minutes = fields.duration
    const unchangedDuration = !!saved && minutes === (saved.duration_minutes ?? null)
    if (minutes !== null) {
        // An unchanged BSON-sized duration can stay in MongoDB without passing through a new JSON write.
        if (!unchangedDuration && (!Number.isSafeInteger(minutes) || minutes < 1)) errors.duration = translate("events:positiveDuration")
        else if (start && !(unchangedDuration && unchangedStart) && !eventEnd(start, minutes, fields.timezone)) {
            errors.duration = translate("events:endRange")
        }
    }

    const { repeat } = fields
    const interval = Number(repeat.interval)
    let repetition = null
    if (repeat.enabled) {
        if (!wholeNumber.test(repeat.interval) || interval < 1 || interval > 365) errors.interval = translate("events:intervalRange")
        const days = repeat.type === "weekly" ? weekCodes.filter(day => repeat.days.includes(day)) : []
        if (repeat.type === "weekly" && !days.length) errors.weekdays = translate("events:weekdaysRequired")
        const until = repeat.end === "until" ? repeat.until : null
        if (repeat.end === "until" && (!isLocalDate(until) || (start && until < fields.date))) {
            errors.until = translate("events:endBeforeStart")
        }
        repetition = { repetition_type: repeat.type, interval, target_day: days, until }
    }

    const reminders = fields.reminders
    if (reminders.length > MAX_EVENT_REMINDERS || new Set(reminders).size !== reminders.length ||
        reminders.some(value => !Number.isInteger(value) || value < 0 || value > MAX_REMINDER_MINUTES)) {
        errors.reminders = translate("events:reminderLimits")
    }
    const tags = fields.tags.map(id => id.toLowerCase())
    if (tags.length > 100 || new Set(tags).size !== tags.length || tags.some(id => !/^[a-f\d]{24}$/.test(id))) {
        errors.tags = translate("events:tagLimits")
    }

    if (Object.keys(errors).length) return { errors }
    const data = { title, description, start_time: start.toString(), duration_minutes: minutes, timezone: fields.timezone, repetition, reminders, tags }
    if (saved?.repetition && !repetition && saved.exceptions?.length) data.exceptions = []
    return { data: saved ? remainingEventPatch(data, saved) : data, errors }
}

const calendarDateDraft = z.union([z.string(), z.object({ text: z.string() })])

const fieldsSchema = z.object({
    title: z.string(), description: z.string(), date: calendarDateDraft, time: z.string(), timezone: z.string(),
    duration: z.number().nullable(),
    repeat: z.object({
        enabled: z.boolean(), type: z.enum(["daily", "weekly", "monthly", "yearly"]), interval: z.string(),
        days: z.array(z.string()), end: z.enum(["never", "until"]), until: calendarDateDraft,
    }),
    reminders: z.array(z.number()), tags: z.array(z.string()), links: z.array(z.unknown()),
})

export function eventFormSchema(getOptions) {
    return fieldsSchema.transform((fields, context) => {
        // Keep message keys in form state so already displayed errors follow the locale.
        const { data, errors } = prepareEventWrite(fields, { ...getOptions(), translate: key => key })
        for (const [field, message] of Object.entries(errors)) {
            context.addIssue({ code: "custom", path: [field], message })
        }
        return data ?? z.NEVER
    })
}

export function formatLocalDate(date) {
    return Temporal.PlainDate.from(date).toLocaleString(regionalLocale(), { dateStyle: "long" })
}

export function repetitionSummary(repeat) {
    if (!repeat.enabled) return i18n.t("events:noRecurrence")
    const interval = Number(repeat.interval) || 1
    const selected = WEEKDAYS.filter(([code]) => repeat.days.includes(code)).map(([code]) => i18n.t(`events:weekday_${code}`))
    const names = new Intl.ListFormat(i18n.resolvedLanguage, { type: "conjunction" }).format(selected)
    const schedule = repeat.type === "weekly" && names
        ? i18n.t("events:repeatWeekdays", { count: interval, names })
        : i18n.t(`events:repeat_${repeat.type}`, { count: interval })
    if (repeat.end === "until" && isLocalDate(repeat.until)) {
        return i18n.t("events:repeatUntil", { schedule, date: formatLocalDate(repeat.until) })
    }
    return i18n.t("events:repeatSentence", { schedule })
}
