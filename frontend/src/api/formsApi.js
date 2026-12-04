import { api } from "@/api/client"

const formPath = id => `/forms/${encodeURIComponent(id)}`

export function createForm(metadata, { signal } = {}) {
    return api("/forms/", { method: "POST", json: metadata, signal })
}

export function getForm(id, { signal } = {}) {
    return api(formPath(id), { signal })
}

export function updateForm(id, metadata, { signal } = {}) {
    return api(formPath(id), { method: "PATCH", json: metadata, signal })
}

export function deleteForm(id, { signal } = {}) {
    return api(formPath(id), { method: "DELETE", signal })
}
