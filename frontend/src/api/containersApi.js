import { api } from "./client.js"
import { formatApiError, readApiError } from "./errors.js"
import { validateDashboardSnapshot } from "../lib/dashboardLayout.js"

export async function fetchContainers({ signal } = {}) {
    const snapshot = await api("/containers/", { signal, cache: "no-store" })
    signal?.throwIfAborted()
    return validateDashboardSnapshot(snapshot)
}

export function fetchContainer(id, signal) {
    return api(`/containers/${encodeURIComponent(id)}`, { signal, cache: "no-store" })
}

export function createContainer(json, signal) {
    return api("/containers/", { method: "POST", json, signal })
}

export function patchContainer(id, json, signal) {
    return api(`/containers/${encodeURIComponent(id)}`, { method: "PATCH", json, signal })
}

export function deleteContainer(id, signal) {
    return api(`/containers/${encodeURIComponent(id)}`, { method: "DELETE", signal })
}

export async function saveContainerLayouts(json, signal) {
    return validateDashboardSnapshot(await api("/containers/layout", { method: "PATCH", json, signal }))
}

export async function containerFailure(error) {
    const status = error instanceof Response ? error.status : undefined
    const payload = await readApiError(error)
    const detail = payload?.detail
    // Older API responses included the attempted insert ID in the English diagnostic.
    const insertId = typeof detail === "string" ? detail.match(/\(ID: ([a-f0-9]{24})\)\.$/)?.[1] : undefined
    const message = formatApiError(error, payload, { fallback: "" }) || undefined
    return { status, detail, message, insertId, uncertain: !status || status >= 500 }
}
