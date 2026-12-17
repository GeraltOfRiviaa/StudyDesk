import { useTranslation } from "react-i18next"
import { createPortal } from "react-dom"
import { BulkActionsButton } from "@/components/buttons/BulkActionsButton"
import { LibraryResults } from "@/components/library/LibraryResults"
import { SortHeading } from "@/components/library/SortHeading"
import { Checkbox } from "@/components/ui/checkbox"
import { useUser } from "@/context/AuthContext"
import { useLibrarySelection } from "@/hooks/useLibrarySelection"
import { useTagLookup } from "@/hooks/useTagLookup"
import { useQueryClient } from "@tanstack/react-query"
import { refreshAccountQueries } from "@/lib/accountQueries"

import { useDashboardListing } from "@/hooks/useDashboardListing"
import { useDashboardListingHost } from "@/hooks/useDashboardListingHost"
import { ListingAddButton, ListingFooter, ListingToolbar } from "./ListingControls"

export function DashboardTable({ item, slot, headerSlot, listingDrafts, working }) {
    const { t } = useTranslation()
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
            <ListingAddButton item={item} slot={headerSlot} disabled={working} initialTagIds={draft.filter_tags} />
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
                        <Checkbox aria-label={t("library:selectItems")} checked={selection.allSelected}
                            indeterminate={selection.someSelected} disabled={!selection.rows.length || working}
                            onCheckedChange={selection.toggleAll} />
                        <SortHeading field="title" label={t("library:title")} sort={draft.sort} order={draft.order}
                            disabled={disabled} onSort={listing.sortBy} />
                    </div>
                    <SortHeading field="tags" label={t("shared:tags")} sort={draft.sort} order={draft.order}
                        disabled={disabled} onSort={listing.sortBy} />
                </div>
                <LibraryResults key={sequence.id} compact itemsMode query={query} rows={selection.rows}
                    itemTags={tags} selected={selection.keys} onToggle={selection.toggle}
                    {...results} onReload={() => { selection.stopAutoSelect(); sequence.restart() }}
                    onScroll={onScroll} />
            </div>
            <ListingFooter listing={listing} status={
                <p role="status" title={message} className="truncate text-xs text-muted-foreground">
                    {message || `${selection.selected.length} selected · ${selection.rows.length} loaded`}
                </p>
            } />
        </>,
        host,
    )
}
