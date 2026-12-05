import { api } from "@/api/client"

const eventPath = id => `/events/${encodeURIComponent(id)}`

export function createEvent(fields, { signal } = {}) {
    return api("/events/", { method: "POST", json: fields, signal })
}

export function getEvent(id, { signal } = {}) {
    return api(eventPath(id), { signal })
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
