import { api } from "@/api/client"

export async function fetchFiles({
    q, ids, tags, match, sort = "updated_at", order = "desc", limit = 50, cursor, signal,
} = {}) {
    const params = new URLSearchParams({ sort, order, limit: String(limit) })
    ids?.forEach(id => params.append("ids", id))
    tags?.forEach(id => params.append("tags", id))
    if (q) params.set("q", q)
    if (match && (tags?.length || match === "none")) params.set("match", match)
    if (cursor) params.set("cursor", cursor)

    const response = await api(`/files/?${params}`, { signal, responseType: "response" })
    const hasMore = response.headers.get("X-Has-More") === "true"
    return {
        items: await response.json(),
        has_more: hasMore,
        next_cursor: hasMore ? response.headers.get("X-Next-Cursor") : null,
    }
}

export function getFile(id, { signal } = {}) {
    return api(`/files/${encodeURIComponent(id)}`, { signal })
}

export function uploadFile(file, { title, tags = [] }, { signal } = {}) {
    const body = new FormData()
    body.append("file", file)
    body.append("metadata", JSON.stringify({ title, tags }))
    // Fetch sets the multipart boundary for this FormData.
    return api("/files/", { method: "POST", body, signal })
}

export function updateFile(id, metadata, { signal } = {}) {
    return api(`/files/${encodeURIComponent(id)}`, { method: "PATCH", json: metadata, signal })
}

async function fileContent(id, action, signal) {
    const response = await api(`/files/${encodeURIComponent(id)}/${action}`, { signal, responseType: "response" })
    const blob = await response.blob()
    signal?.throwIfAborted()
    return blob
}

export function fetchFilePreview(id, { signal } = {}) {
    return fileContent(id, "preview", signal)
}

export function downloadFile(id, { signal } = {}) {
    return fileContent(id, "download", signal)
}
