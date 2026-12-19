import { useTranslation } from "react-i18next"
import { createPortal } from "react-dom"
import { LibraryResults } from "@/components/library/LibraryResults"
import { ListingTagBadges } from "@/components/library/ListingTagBadges"
import { useItemModal } from "@/context/ItemsModalContext"
import { useDashboardListing } from "@/hooks/useDashboardListing"
import { useDashboardListingHost } from "@/hooks/useDashboardListingHost"
import { useTagLookup } from "@/hooks/useTagLookup"
import { ListingAddButton, ListingFooter, ListingToolbar } from "./ListingControls"

export function DashboardCatalog({ item, slot, headerSlot, listingDrafts, working }) {
    const { t } = useTranslation()
    const listing = useDashboardListing(item, slot, listingDrafts, working)
    const { query, sequence, results, draft, message } = listing
    const { host, onScroll } = useDashboardListingHost(slot, sequence.id, true)
    const { openItem } = useItemModal()
    const tags = useTagLookup(query.items.flatMap(row => row.tags ?? []))
    const tagsById = new Map(tags.map(tag => [tag.id, tag]))

    return createPortal(
        <>
            <ListingAddButton item={item} slot={headerSlot} disabled={listing.disabled} initialTagIds={draft.filter_tags} />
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
                                    <button type="button" data-tour="catalog-card" data-tour-item={row.id} className="flex h-full min-h-16 w-full min-w-0 cursor-pointer flex-col justify-center gap-1 rounded-xl border bg-card px-2 py-1.5 text-card-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                                        aria-label={t("dashboard:openNamed", { type: t(`shared:object_${row.type}`), title: row.title })}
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
            <ListingFooter listing={listing} status={message && (
                <p role="status" title={message} className="truncate text-xs text-muted-foreground">{message}</p>
            )} />
        </>,
        host,
    )
}
