import { api, getApiUrl } from "@/api/client"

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
    signal?.throwIfAborted()
    const response = await api(contentPath(id, action), { signal, responseType: "response" })
    const blob = await response.blob()
    signal?.throwIfAborted()
    return blob
}

function contentPath(id, action) {
    return `/files/${encodeURIComponent(id)}/${action}`
}

export function filePreviewUrl(id) {
    return getApiUrl(contentPath(id, "preview"))
}

export async function checkPdfPreview(id, { signal } = {}) {
    signal?.throwIfAborted()
    const response = await api(contentPath(id, "preview"), {
        signal, responseType: "response", headers: { Range: "bytes=0-0" },
    })
    // The response status already reflects the server's integrity check. Discard its body,
    // including in deployments where an intermediary ignores the Range header.
    await response.body?.cancel()
    signal?.throwIfAborted()
    if (response.headers.get("Content-Type") !== "application/pdf") {
        throw new Error("Unexpected PDF preview content type")
    }
}

export function fetchFilePreview(id, { signal } = {}) {
    return fileContent(id, "preview", signal)
}

export function downloadFile(id, { signal } = {}) {
    return fileContent(id, "download", signal)
}
