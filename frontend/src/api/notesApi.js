import { api } from "@/api/client"

export function getNote(id, { signal } = {}) {
    return api(`/notes/${encodeURIComponent(id)}`, { signal })
}
