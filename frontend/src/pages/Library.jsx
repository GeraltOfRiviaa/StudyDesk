import { formatNumber } from "@/i18n/regional"
import { useTranslation } from "react-i18next"
import { Search } from "@/components/searches/Search"
import { BulkActionsButton } from "@/components/buttons/BulkActionsButton"
import { ItemTypesButton } from "@/components/buttons/ItemTypesButton"
import { Switch } from "@/components/ui/switch"
import { FilterButton } from "@/components/buttons/FilterButton"
import { AddItemButton } from "@/components/buttons/AddItemsButton"
import { Checkbox } from "@/components/ui/checkbox"
import { LibraryResults } from "@/components/library/LibraryResults"
import { SortHeading } from "@/components/library/SortHeading"

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import { useLibraryFilters } from "@/hooks/useLibraryFilters"
import { useLibrary, useLibrarySequence, useLibraryTags } from "@/hooks/useLibrary"
import { useDebounce } from "@/hooks/useDebounce"
import { useLibrarySelection } from "@/hooks/useLibrarySelection"
import { useTagLookup } from "@/hooks/useTagLookup"
import { ITEM_TYPES } from "@/lib/itemTypes"
import { refreshAccountQueries } from "@/lib/accountQueries"

const itemCreateOptions = Object.values(ITEM_TYPES).map(({ type, canCreate }) => ({
    type,
    disabled: !canCreate,
}))

const tagCreateOptions = [{ type: "tag" }]

function hasRestrictiveFilters(filters, itemsMode) {
    if (!itemsMode) return !!filters.q.trim()

    // The API treats an empty list, "all", and all four collections as the same scope.
    const restrictsType = filters.collections.length > 0 && !filters.collections.includes("all")
        && Object.values(ITEM_TYPES).some(({ collection }) => !filters.collections.includes(collection))
    return !!filters.q || restrictsType || filters.match === "none" || filters.tags.length > 0
}

function Library() {
    const { t } = useTranslation()
    const [itemsMode, setItemsMode] = useState(true)

    const { user, session } = useUser()
    const { openItem } = useItemModal()
    const queryClient = useQueryClient()

    // Read filters from URL
    const { filters, setFilter, setSort, resetFilters } = useLibraryFilters()
    const viewKey = JSON.stringify([user?.id, itemsMode, filters])

    // Update the URL immediately, but debounce the API search
    const debouncedSearch = useDebounce(filters.q, 300)
    const isSearchPending = filters.q !== debouncedSearch

    const handleResetFilters = () => resetFilters({ preserveItemFilters: !itemsMode })

    const itemParams = {
        ...filters,
        q: debouncedSearch,
        tags: filters.match === "none" ? [] : filters.tags,
    }

    // The tags list has its own sort fields. Keep the item sort in the URL for switching back.
    const tagSort = ["title", "created_at", "updated_at"].includes(filters.sort)
        ? filters.sort
        : "updated_at"
    const tagParams = {
        q: debouncedSearch.trim(),
        sort: tagSort === "title" ? "name" : tagSort,
        order: filters.order,
    }
    const sequence = useLibrarySequence(JSON.stringify([user?.id, itemsMode, itemsMode ? itemParams : tagParams]))
    const itemsQuery = useLibrary(itemParams, itemsMode && !isSearchPending, sequence.id)
    const libraryTagsQuery = useLibraryTags(tagParams, !itemsMode && !isSearchPending, sequence.id)

    const itemTags = useTagLookup(itemsMode ? itemsQuery.items.flatMap(item => item.tags ?? []) : [])

    const activeQuery = itemsMode ? itemsQuery : libraryTagsQuery
    const listFailed = activeQuery.isError && activeQuery.items.length === 0
    const initialError = !isSearchPending && listFailed
    const initialLoading = isSearchPending || (!initialError && !activeQuery.hasData)
    const selection = useLibrarySelection(viewKey, activeQuery, !initialLoading && !initialError)

    const retryInitialLoad = () => {
        if (listFailed) void activeQuery.refetch({ cancelRefetch: false })
    }

    const reloadResults = () => {
        selection.stopAutoSelect()
        sequence.restart()
    }

    const handleDeleteSettled = async completedItems => {
        if (session.signal.aborted) return
        selection.removeCompleted(completedItems)
        await refreshAccountQueries(queryClient, session, { containers: true })
    }

    const selectAll = (
        <Checkbox
            aria-label={itemsMode ? t("library:selectItems") : t("library:selectTags")}
            checked={selection.allSelected}
            indeterminate={selection.someSelected}
            disabled={selection.rows.length === 0}
            onCheckedChange={selection.toggleAll}
        />
    )

    return (
        <div
            id="library-mobile"
            data-tour="library"
            className="flex flex-col h-full overflow-hidden px-4 gap-2 mx-auto md:max-w-200 lg:max-w-250"
        >
            {/* Library controls */}
            <div className="shrink-0 flex flex-col gap-2">
                <h1 className="font-bold text-4xl pb-2 text-center">
                    {t("shared:library")}
                </h1>

                <Search
                    value={filters.q}
                    onChange={value => setFilter("q", value)}
                    placeholder={itemsMode ? t("library:searchTitle") : t("library:searchName")}
                    maxLength={150}
                />

                <div className="flex flex-wrap justify-between gap-2">
                    <div className="my-auto flex flex-wrap gap-2">
                        <BulkActionsButton
                            size="sm"
                            itemsMode={itemsMode}
                            selected={selection.selected}
                            onDeleteSettled={handleDeleteSettled}
                        />

                        <ItemTypesButton
                            size="sm"
                            disabled={!itemsMode}
                            value={filters.collections}
                            onChange={value => setFilter("collections", value)}
                        />
                    </div>

                    <FilterButton
                        size="sm"
                        itemsMode={itemsMode}
                        selectedTags={filters.match === "none" ? [] : filters.tags}
                        match={filters.match}
                        sort={itemsMode ? filters.sort : tagSort}
                        order={filters.order}
                        onTagsChange={value => setFilter("tags", value)}
                        onMatchChange={value => setFilter("match", value)}
                        onSortChange={value => setFilter("sort", value)}
                        onOrderChange={value => setFilter("order", value)}
                        onReset={handleResetFilters}
                    />
                </div>
            </div>

            {/* Library table */}
            <div className="flex-1 min-h-0 flex flex-col border rounded-md overflow-hidden">

                <div role={itemsMode ? "table" : undefined} aria-label={itemsMode ? t("library:libraryItems") : undefined}
                    className="flex min-h-0 flex-1 flex-col">
                    {itemsMode ? (
                        <div role="row" className="grid grid-cols-[minmax(0,1fr)_7rem] md:grid-cols-[minmax(0,1fr)_11rem_7rem] lg:grid-cols-[minmax(0,1fr)_14rem_8rem_8rem] items-center gap-2 px-2 h-10 shrink-0 bg-card border-b overflow-y-hidden [scrollbar-gutter:stable]">
                            <div className="flex min-w-0 items-center gap-2" role="presentation">
                                {selectAll}
                                <SortHeading field="title" label={t("library:title")} sort={filters.sort} order={filters.order} onSort={setSort} />
                            </div>
                            <SortHeading field="tags" label={t("shared:tags")} sort={filters.sort} order={filters.order} onSort={setSort} />
                            <SortHeading field="created_at" label={t("library:createdAt")} className="hidden md:block"
                                sort={filters.sort} order={filters.order} onSort={setSort} />
                            <SortHeading field="updated_at" label={t("library:updatedAt")} className="hidden lg:block"
                                sort={filters.sort} order={filters.order} onSort={setSort} />
                        </div>
                    ) : (
                        <div className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_7rem] md:grid-cols-[minmax(0,1fr)_8rem_8rem] items-center gap-2 px-2 h-10 shrink-0 bg-card border-b overflow-y-hidden scrollbar-gutter-stable">
                            <div className="flex min-w-0 items-center gap-2">
                                {selectAll}
                                <p className="text-lg">{t("library:name")}</p>
                            </div>

                            <p className="hidden sm:block">{t("library:createdAt")}</p>
                            <p className="hidden md:block">{t("library:updatedAt")}</p>
                        </div>
                    )}

                    {/* A new view gets its own scroll position and observer cursor history. */}
                    <LibraryResults
                        key={`${viewKey}:${sequence.id}`}
                        itemsMode={itemsMode}
                        query={activeQuery}
                        rows={selection.rows}
                        itemTags={itemTags}
                        selected={selection.keys}
                        onToggle={selection.toggle}
                        initialLoading={initialLoading}
                        initialError={initialError}
                        initialRetrying={listFailed && activeQuery.fetchStatus !== "idle"}
                        onInitialRetry={retryInitialLoad}
                        onReload={reloadResults}
                        restricted={hasRestrictiveFilters(filters, itemsMode)}
                        onReset={handleResetFilters}
                    />
                </div>

                {/* Footer */}
                <div className="grid min-h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 border-t bg-card px-2 py-2 min-[400px]:grid-cols-[auto_minmax(0,1fr)_auto]">
                    <div className="flex shrink-0 items-center gap-2">
                        <p>{t("library:items")}</p>

                        <Switch
                            aria-label={t("library:showTags")}
                            checked={!itemsMode}
                            onCheckedChange={checked => setItemsMode(!checked)}
                        />

                        <p>{t("shared:tags")}</p>
                    </div>

                    <p role="status" className="min-w-0 text-center text-xs tabular-nums text-muted-foreground sm:text-sm">
                        {t("library:selectionStatus", { selected: formatNumber(selection.selected.length), loaded: formatNumber(selection.rows.length) })}
                    </p>

                    <div className="col-span-full justify-self-center min-[400px]:col-auto min-[400px]:justify-self-end">
                        <AddItemButton
                            size="sm"
                            onSelectType={type => openItem(type, null, "create")}
                            onImportGift={itemsMode ? () => openItem("form", null, "importGift") : undefined}
                            items={itemsMode ? itemCreateOptions : tagCreateOptions}
                        />
                    </div>
                </div>
            </div>
        </div>
    )
}

export { Library }
