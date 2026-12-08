import { useQueries } from "@tanstack/react-query"
import { lookupTagBatch } from "@/api/tagLookup"
import { useUser } from "@/context/AuthContext"

const MAX_LOOKUP_IDS = 100

export function tagLookupOptions(session, ids) {
    if (!session) return []
    const tagIds = [...new Set(ids.filter(id => /^[a-f\d]{24}$/i.test(id)).map(id => id.toLowerCase()))]
    const queries = []
    // Chunk in first-seen order so appended Library rows leave completed batches intact.
    for (let start = 0; start < tagIds.length; start += MAX_LOOKUP_IDS) {
        const batch = tagIds.slice(start, start + MAX_LOOKUP_IDS).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
        queries.push({
            queryKey: ["tags", session.userId, "lookup", batch],
            queryFn: ({ signal }) => {
                session.signal.throwIfAborted()
                return lookupTagBatch(batch, AbortSignal.any([signal, session.signal]))
            },
        })
    }
    return queries
}

export function useTagLookup(ids) {
    const { session } = useUser()
    const results = useQueries({ queries: tagLookupOptions(session, ids) })
    return results.flatMap(result => result.data ?? [])
}
