import { useDebounce } from "@/hooks/useDebounce"
import { useLibrary, useLibrarySequence } from "@/hooks/useLibrary"
import { changeFilterMatch, changeFilterTags, settingsPatch } from "@/lib/dashboardSettings"
import { ITEM_TYPES } from "@/lib/itemTypes"

export function useDashboardListing(item, slot, listingDrafts, working) {
    const { base, draft, unresolved, message } = listingDrafts.get(item)
    const dirty = Object.keys(settingsPatch(item.view, base, draft)).length > 0
    const search = draft.filter_query.trim()
    const q = useDebounce(search, 300)
    const criteria = {
        collections: [ITEM_TYPES[item.type].collection], q: search, tags: [...draft.filter_tags].sort(),
        match: draft.filter_match, sort: draft.sort, order: draft.order,
        ...(item.view === "catalog" ? { includeDescription: true } : {}),
    }
    const criteriaKey = JSON.stringify(criteria)
    const sequence = useLibrarySequence(criteriaKey)
    const query = useLibrary({ ...criteria, q }, !!slot && q === search, sequence.id, item)
    const waiting = q !== search
    const initialError = !waiting && query.isError && !query.items.length
    const initialLoading = waiting || (!initialError && !query.hasData)
    const change = update => listingDrafts.change(item, update)
    const set = (key, value) => change(previous => ({ ...previous, [key]: value }))
    const reset = () => change(previous => ({
        ...previous, filter_query: "", filter_tags: [], filter_match: null, sort: "updated_at", order: "desc",
    }))

    return {
        query, criteriaKey, sequence, draft, dirty, unresolved, message, working, disabled: working || unresolved,
        setSearch: query => set("filter_query", query),
        setTags: values => change(previous => changeFilterTags(previous, values)),
        setMatch: value => change(previous => changeFilterMatch(previous, value)),
        setSort: value => set("sort", value),
        setOrder: value => set("order", value),
        sortBy: (field, order) => change(previous => ({ ...previous, sort: field, order })),
        reset,
        save: () => listingDrafts.save(item, unresolved),
        cancel: () => {
            if (!unresolved || window.confirm("The settings update could still take effect. Close the draft?")) {
                listingDrafts.cancel(item.id)
            }
        },
        results: {
            initialError, initialLoading, initialRetrying: query.fetchStatus !== "idle",
            onInitialRetry: () => query.refetch({ cancelRefetch: false }),
            restricted: !!search || !!draft.filter_tags.length || draft.filter_match === "none",
            onReset: reset,
        },
    }
}
