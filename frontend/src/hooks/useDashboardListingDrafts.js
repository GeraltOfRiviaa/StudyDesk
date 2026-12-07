import { useState } from "react"
import { useQueries } from "@tanstack/react-query"
import { lookupTagBatch, missingTagIds, tagIdBatches } from "@/api/tagLookup"
import { containerSettings, settingsPatch, withoutUnavailableTags } from "@/lib/dashboardSettings"

export function useDashboardListingDrafts(session, savedItems, saveSettings) {
    const [drafts, setDrafts] = useState({})
    const [unavailable, setUnavailable] = useState(() => new Set())
    const active = Object.values(drafts).filter(entry => savedItems.some(saved => saved.id === entry.id))
    const batches = tagIdBatches(active.flatMap(entry => [...entry.base.filter_tags, ...entry.draft.filter_tags])
        .filter(id => !unavailable.has(id)))
    const checks = useQueries({
        queries: batches.map(ids => ({
            queryKey: ["tags", session.userId, "dashboard-draft", session.version, ids],
            queryFn: ({ signal }) => lookupTagBatch(ids, AbortSignal.any([signal, session.signal])),
            enabled: !session.signal.aborted,
            refetchOnWindowFocus: "always",
            refetchOnReconnect: "always",
        })),
    })
    const newlyMissing = batches.flatMap((ids, index) => checks[index].isSuccess
        ? missingTagIds(ids, checks[index].data) : [])

    function forget(ids) {
        if (!ids.size || session.signal.aborted) return
        setUnavailable(previous => new Set([...previous, ...ids]))
    }

    // Remember only IDs covered by a successful complete lookup. The next
    // render excludes confirmed IDs from the lookup batches.
    if (newlyMissing.length && !session.signal.aborted) setUnavailable(new Set([...unavailable, ...newlyMissing]))

    function get(item) {
        const saved = containerSettings(savedItems.find(value => value.id === item.id) ?? item)
        const entry = drafts[item.id] ?? { id: item.id, view: item.view, base: saved, draft: saved }
        return {
            ...entry,
            base: withoutUnavailableTags(entry.base, unavailable),
            draft: withoutUnavailableTags(entry.draft, unavailable),
        }
    }

    function change(item, update) {
        const fallback = get(item)
        setDrafts(previous => {
            const entry = previous[item.id] ?? fallback
            const draft = withoutUnavailableTags(entry.draft, unavailable)
            return { ...previous, [item.id]: { ...entry, draft: withoutUnavailableTags(update(draft), unavailable) } }
        })
    }

    function cancel(id) {
        setDrafts(previous => {
            const next = { ...previous }
            delete next[id]
            return next
        })
    }

    async function save(item, checkOnly = false) {
        const entry = get(item)
        // The text box writes to the draft immediately. The listing debounce never supplies save values.
        const desired = entry.base.title !== entry.draft.title ? { ...entry.draft, title: entry.draft.title.trim() } : entry.draft
        const patch = settingsPatch(item.view, entry.base, desired)
        if (!desired.title || (!Object.keys(patch).length && !entry.unresolved)) return
        const result = await saveSettings(item, entry.base, desired, checkOnly, forget)
        if (!result || session.signal.aborted) return
        if (result.close) cancel(item.id)
        else {
            setDrafts(previous => {
                const base = result.saved ? containerSettings(result.saved) : entry.base
                return { ...previous, [item.id]: {
                    ...entry, base, draft: { ...base, ...patch }, message: result.message, unresolved: result.unresolved,
                } }
            })
        }
        return result
    }

    return {
        get, change, cancel, save,
        dirty: active.some(entry => entry.unresolved || Object.keys(settingsPatch(entry.view,
            withoutUnavailableTags(entry.base, unavailable), withoutUnavailableTags(entry.draft, unavailable))).length > 0),
    }
}
