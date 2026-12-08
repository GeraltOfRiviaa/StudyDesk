import { api } from "@/api/client"

const eventPath = id => `/events/${encodeURIComponent(id)}`

export function createEvent(fields, { signal } = {}) {
    return api("/events/", { method: "POST", json: fields, signal })
}

export function getEvent(id, { signal } = {}) {
    return api(eventPath(id), { signal })
}

export function getNextEventOccurrence(id, { signal } = {}) {
    return api(`${eventPath(id)}/next-occurrence`, { signal, cache: "no-store" })
}

export function updateEvent(id, fields, { signal } = {}) {
    return api(eventPath(id), { method: "PATCH", json: fields, signal })
}

export function deleteEvent(id, { signal } = {}) {
    return api(eventPath(id), { method: "DELETE", signal })
}

const exceptionPath = (id, date) => `${eventPath(id)}/exceptions/${encodeURIComponent(date)}`

export function excludeOccurrence(id, date, { signal } = {}) {
    return api(exceptionPath(id, date), { method: "PUT", signal })
}

export function restoreOccurrence(id, date, { signal } = {}) {
    return api(exceptionPath(id, date), { method: "DELETE", signal })
}

export async function fetchEventOccurrences({ rangeStart, rangeEnd, cursor, signal, tags = [], match }) {
    const params = new URLSearchParams({ range_start: rangeStart, range_end: rangeEnd, limit: "250" })
    if (cursor) params.set("cursor", cursor)
    tags.forEach(id => params.append("tags", id))
    if (match && (tags.length || match === "none")) params.set("match", match)
    const response = await api(`/events/occurrences?${params}`, { signal, cache: "no-store", responseType: "response" })
    const more = response.headers.get("X-Has-More")
    const items = await response.json()
    if (!Array.isArray(items) || !["true", "false"].includes(more)) throw new Error("Invalid occurrence page")
    return { items, hasMore: more === "true", cursor: response.headers.get("X-Next-Cursor") }
}
