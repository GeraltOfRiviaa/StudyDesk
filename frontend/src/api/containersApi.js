import { api } from "./client.js"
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
    const { detail } = (status && await error.json().catch(() => null)) || {}
    const message = typeof detail === "string" ? detail :
        detail?.message ?? (Array.isArray(detail) ? detail.find(entry => entry?.msg)?.msg : undefined)
    return { status, detail, message, uncertain: !status || status >= 500 }
}
