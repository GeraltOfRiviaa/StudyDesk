import { useDebounce } from "@/hooks/useDebounce"
import { useLibrary, useLibrarySequence } from "@/hooks/useLibrary"
import { dashboardFilterControls } from "@/lib/dashboardSettings"
import { ITEM_TYPES } from "@/lib/itemTypes"

export function useDashboardListing(item, slot, listingDrafts, working) {
    const controls = dashboardFilterControls(item, listingDrafts, working)
    const { draft, change } = controls
    const search = draft.filter_query.trim()
    const q = useDebounce(search, 300)
    const criteria = {
        collections: [ITEM_TYPES[item.type].collection], q: search, tags: [...draft.filter_tags].sort((a, b) => a < b ? -1 : a > b ? 1 : 0),
        match: draft.filter_match, sort: draft.sort, order: draft.order,
        ...(item.view === "catalog" ? { includeDescription: true } : {}),
    }
    const criteriaKey = JSON.stringify(criteria)
    const sequence = useLibrarySequence(criteriaKey)
    const query = useLibrary({ ...criteria, q }, !!slot && q === search, sequence.id, item)
    const waiting = q !== search
    const initialError = !waiting && query.isError && !query.items.length
    const initialLoading = waiting || (!initialError && !query.hasData)
    const set = (key, value) => change(previous => ({ ...previous, [key]: value }))

    return {
        ...controls, query, criteriaKey, sequence,
        setSearch: query => set("filter_query", query),
        setSort: value => set("sort", value),
        setOrder: value => set("order", value),
        sortBy: (field, order) => change(previous => ({ ...previous, sort: field, order })),
        results: {
            initialError, initialLoading, initialRetrying: query.fetchStatus !== "idle",
            onInitialRetry: () => query.refetch({ cancelRefetch: false }),
            restricted: !!search || !!draft.filter_tags.length || draft.filter_match === "none",
            onReset: controls.reset,
        },
    }
}
