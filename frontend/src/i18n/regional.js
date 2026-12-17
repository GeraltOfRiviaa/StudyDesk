import { Temporal } from "@js-temporal/polyfill"
import i18n from "./index.js"

const englishDate = /^(\d{2})\/(\d{2})\/(\d{4})$/
const czechDate = /^(\d{2})\.(\d{2})\.(\d{4})$/
const isoDate = /^\d{4}-\d{2}-\d{2}$/

export function regionalLocale(language = i18n.resolvedLanguage) {
    return language === "cs" ? "cs-CZ" : "en-US"
}

export function regionalDateFormat(options, language) {
    return new Intl.DateTimeFormat(regionalLocale(language), { hourCycle: "h23", ...options })
}

export function formatDate(value, options = { dateStyle: "medium" }, language) {
    if (value == null || value === "") return "—"
    const date = value instanceof Date || typeof value === "number" ? value : new Date(value)
    return regionalDateFormat(options, language).format(date)
}

export function formatNumber(value, options, language) {
    return new Intl.NumberFormat(regionalLocale(language), options).format(value)
}

export function formatPercentage(value, maximumFractionDigits = 2, language) {
    return formatNumber(value / 100, { style: "percent", maximumFractionDigits }, language)
}

export function formatRelativeTime(value, unit, language) {
    return new Intl.RelativeTimeFormat(regionalLocale(language)).format(value, unit)
}

export function isCalendarDate(value) {
    if (typeof value !== "string" || !isoDate.test(value) || value.startsWith("0000-")) return false
    try {
        return Temporal.PlainDate.from(value).toString() === value
    } catch {
        return false
    }
}

export function editableDatePattern(language) {
    return language === "cs" ? "DD.MM.YYYY" : "MM/DD/YYYY"
}

export function parseEditableDate(text, language) {
    const groups = (language === "cs" ? czechDate : englishDate).exec(text)
    if (!groups) return null
    const [, first, second, year] = groups
    const [day, month] = language === "cs" ? [first, second] : [second, first]
    const date = `${year}-${month}-${day}`
    return isCalendarDate(date) ? date : null
}

export function dateDraft(text, language) {
    // Invalid text has its own form-state shape so it can never be mistaken for an ISO date.
    return text ? parseEditableDate(text, language) ?? { text } : ""
}

export function formatDateDraft(value, language) {
    if (value && typeof value === "object") return value.text
    if (!isCalendarDate(value)) return ""
    const [year, month, day] = value.split("-")
    return language === "cs" ? `${day}.${month}.${year}` : `${month}/${day}/${year}`
}
