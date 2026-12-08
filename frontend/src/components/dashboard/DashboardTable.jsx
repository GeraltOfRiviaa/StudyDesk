import { createPortal } from "react-dom"
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"
import { BulkActionsButton } from "@/components/buttons/BulkActionsButton"
import { LibraryResults } from "@/components/library/LibraryResults"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { useUser } from "@/context/AuthContext"
import { useLibrarySelection } from "@/hooks/useLibrarySelection"
import { useTagLookup } from "@/hooks/useTagLookup"
import { useQueryClient } from "@tanstack/react-query"
import { refreshAccountQueries } from "@/lib/accountQueries"

import { useDashboardListing } from "@/hooks/useDashboardListing"
import { useDashboardListingHost } from "@/hooks/useDashboardListingHost"
import { ListingToolbar, ListingDraftActions } from "./ListingControls"

function SortHeading({ field, label, sort, order, disabled, onSort }) {
    const active = sort === field
    const Icon = active ? (order === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown
    return (
        <div role="columnheader" aria-sort={active ? (order === "asc" ? "ascending" : "descending") : undefined}
            className="min-w-0">
            <Button type="button" size="xs" variant="ghost" disabled={disabled}
                aria-label={`Sort by ${label.toLowerCase()}`} onClick={() => onSort(field, active && order === "asc" ? "desc" : "asc")}>
                {label}<Icon aria-hidden="true" />
            </Button>
        </div>
    )
}

export function DashboardTable({ item, slot, listingDrafts, working }) {
    const { session } = useUser()
    const queryClient = useQueryClient()
    const listing = useDashboardListing(item, slot, listingDrafts, working)
    const { query, sequence, criteriaKey, draft, disabled, message, results } = listing
    const { initialError, initialLoading } = results
    const selection = useLibrarySelection(criteriaKey, query, !initialLoading && !initialError)
    const tags = useTagLookup(selection.rows.flatMap(row => row.tags ?? []))
    const { host, onScroll } = useDashboardListingHost(slot, sequence.id)

    return createPortal(
        <>
            <ListingToolbar title={item.title} listing={listing}>
                <BulkActionsButton size="sm" compact itemsMode selected={selection.selected}
                    disabled={working || initialLoading || initialError} onDeleteSettled={async completed => {
                        if (session.signal.aborted) return
                        selection.removeCompleted(completed)
                        await refreshAccountQueries(queryClient, session, { containers: true })
                    }} />
            </ListingToolbar>
            <div role="table" aria-label={item.title} className="flex min-h-0 flex-1 flex-col overflow-hidden border-y">
                <div role="row" className="dashboard-table-columns grid shrink-0 items-center gap-1 border-b bg-card px-2 [scrollbar-gutter:stable] overflow-y-hidden">
                    <div className="flex min-w-0 items-center gap-1" role="presentation">
                        <Checkbox aria-label="Select all loaded items" checked={selection.allSelected}
                            indeterminate={selection.someSelected} disabled={!selection.rows.length || working}
                            onCheckedChange={selection.toggleAll} />
                        <SortHeading field="title" label="Title" sort={draft.sort} order={draft.order}
                            disabled={disabled} onSort={listing.sortBy} />
                    </div>
                    <SortHeading field="tags" label="Tags" sort={draft.sort} order={draft.order}
                        disabled={disabled} onSort={listing.sortBy} />
                </div>
                <LibraryResults key={sequence.id} compact itemsMode query={query} rows={selection.rows}
                    itemTags={tags} selected={selection.keys} onToggle={selection.toggle}
                    {...results} onReload={() => { selection.stopAutoSelect(); sequence.restart() }}
                    onScroll={onScroll} />
            </div>
            <footer data-dashboard-listing-footer className="@container/listing-footer flex min-h-7 shrink-0 items-center justify-between gap-1 px-2 py-0.5">
                <span role="status" title={message} className="min-w-0 truncate text-xs text-muted-foreground">
                    {message || `${selection.selected.length} selected · ${selection.rows.length} loaded`}
                </span>
                <ListingDraftActions listing={listing} />
            </footer>
        </>,
        host,
    )
}
