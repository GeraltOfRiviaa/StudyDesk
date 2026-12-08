export const MAX_OCCURRENCE_REQUESTS = 100

export class OccurrenceRequestLimit extends Error {
    constructor() {
        super("Occurrence request limit reached")
    }
}

async function exceedsRangeLimit(error) {
    if (!(error instanceof Response) || error.status !== 422) return false
    const body = await error.clone().json().catch(() => null)
    return typeof body?.detail === "string" &&
        /^(Range (matches|expands to) more than |occurrence calculation exceeds )/.test(body.detail)
}

export async function loadOccurrenceWindows(loadPage, initial, { signal, split, keep, key }) {
    let requests = 0
    const items = new Map()

    async function read(window) {
        const { rangeStart, rangeEnd } = window
        if (rangeStart === rangeEnd) return
        const seen = new Set()
        const rows = new Map()
        let cursor
        try {
            do {
                signal.throwIfAborted()
                // Parent pages and failed requests count against the same budget as child windows.
                if (requests >= MAX_OCCURRENCE_REQUESTS) throw new OccurrenceRequestLimit()
                requests++
                const page = await loadPage({ rangeStart, rangeEnd, cursor, signal })
                signal.throwIfAborted()
                for (const item of page.items) {
                    if (!keep || keep(item, window)) rows.set(key(item), item)
                }
                if (!page.hasMore) break
                cursor = page.cursor
                if (!cursor || seen.has(cursor)) throw new Error("Invalid occurrence cursor")
                seen.add(cursor)
            } while (cursor)
        } catch (error) {
            const parts = split(window)
            if (!parts || !await exceedsRangeLimit(error)) throw error
            // Discard the partial parent. Each child starts a new cursor chain.
            for (const part of parts) await read(part)
            return
        }
        for (const [id, item] of rows) items.set(id, item)
    }

    await read(initial)
    return [...items.values()]
}
