import { createPortal } from "react-dom"
import { Plus } from "lucide-react"
import { LibraryResults } from "@/components/library/LibraryResults"
import { ListingTagBadges } from "@/components/library/ListingTagBadges"
import { Button } from "@/components/ui/button"
import { useItemModal } from "@/context/ItemsModalContext"
import { useDashboardListing } from "@/hooks/useDashboardListing"
import { useDashboardListingHost } from "@/hooks/useDashboardListingHost"
import { useTagLookup } from "@/hooks/useTagLookup"
import { ITEM_TYPES } from "@/lib/itemTypes"
import { ListingDraftActions, ListingToolbar } from "./ListingControls"

export function DashboardCatalog({ item, slot, listingDrafts, working }) {
    const listing = useDashboardListing(item, slot, listingDrafts, working)
    const { query, sequence, results, draft, message } = listing
    const { host, onScroll } = useDashboardListingHost(slot, sequence.id, true)
    const { openItem } = useItemModal()
    const tags = useTagLookup(query.items.flatMap(row => row.tags ?? []))
    const tagsById = new Map(tags.map(tag => [tag.id, tag]))

    return createPortal(
        <>
            <ListingToolbar title={item.title} listing={listing} />
            <LibraryResults key={sequence.id} itemsMode query={query} rows={query.items} {...results}
                onReload={sequence.restart} onScroll={onScroll} catalogCards={
                    <div role="list" aria-label={item.title} className="dashboard-catalog-cards grid gap-2 p-2">
                        {query.items.map(row => {
                            const key = `${row.type}:${row.id}`
                            const description = typeof row.description === "string" ? row.description.trim() : ""
                            const cardTags = (row.tags ?? []).map(id => tagsById.get(id)).filter(Boolean)
                            return (
                                <div key={key} role="listitem" data-catalog-card={key} className="@container/catalog-card min-w-0">
                                    <button type="button" className="flex h-full min-h-16 w-full min-w-0 cursor-pointer flex-col justify-center gap-1 rounded-xl border bg-card px-2 py-1.5 text-card-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                                        aria-label={`Open ${ITEM_TYPES[row.type].label.toLowerCase()} ${row.title}`}
                                        onClick={() => openItem(row.type, row.id)}>
                                        <span title={row.title} className="w-full truncate text-center text-sm font-semibold">{row.title}</span>
                                        {description && <span data-catalog-description className="line-clamp-2 w-full text-center text-xs text-muted-foreground">
                                            {description}
                                        </span>}
                                        {!!cardTags.length && <span className="flex w-full justify-center">
                                            <ListingTagBadges tags={cardTags} variant="catalog" />
                                        </span>}
                                    </button>
                                </div>
                            )
                        })}
                    </div>
                } />
            <footer data-dashboard-listing-footer className="@container/listing-footer shrink-0 border-t px-2 py-1">
                {message && <p role="status" title={message} className="truncate text-center text-xs text-muted-foreground">{message}</p>}
                <ListingDraftActions listing={listing}>
                    <Button type="button" size="icon-sm" className="col-start-2 row-start-1" disabled={listing.disabled}
                        aria-label={`Add item to ${item.title}`}
                        onClick={() => openItem(item.type, null, "create", { initialTagIds: draft.filter_tags })}>
                        <Plus aria-hidden="true" />
                    </Button>
                </ListingDraftActions>
            </footer>
        </>,
        host,
    )
}
