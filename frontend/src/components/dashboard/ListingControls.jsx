import { Check, X } from "lucide-react"
import { FilterButton } from "@/components/buttons/FilterButton"
import { Search } from "@/components/searches/Search"
import { Button } from "@/components/ui/button"

export function ListingToolbar({ title, listing, children }) {
    const { draft, disabled } = listing
    return (
        <div className="flex shrink-0 items-center gap-1 px-2 py-1">
            <Search value={draft.filter_query} onChange={listing.setSearch}
                label={`Search ${title}`} placeholder="Filter by title…" maxLength={150} compact disabled={disabled} />
            {children}
            <FilterButton size="sm" compact disabled={disabled} selectedTags={draft.filter_tags}
                match={draft.filter_match} sort={draft.sort} order={draft.order}
                onTagsChange={listing.setTags} onMatchChange={listing.setMatch}
                onSortChange={listing.setSort} onOrderChange={listing.setOrder} onReset={listing.reset} />
        </div>
    )
}

export function ListingDraftActions({ listing, children }) {
    const { dirty, unresolved, working, cancel, save } = listing
    const active = dirty || unresolved
    const label = unresolved ? "Check settings" : "Save filters"
    if (!active && !children) return null
    return (
        <div className={children ? "grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1"
            : "flex shrink-0 gap-1"}>
            {active && <Button type="button" size="xs" variant="outline" aria-label="Cancel" disabled={working} onClick={cancel}
                className={children ? "col-start-1 row-start-1 justify-self-start" : undefined}>
                {children ? <><X aria-hidden="true" className="@min-[270px]/tile:hidden" />
                    <span className="hidden @min-[270px]/tile:inline">Cancel</span></> : "Cancel"}
            </Button>}
            {children}
            {active && <Button type="button" size="xs" aria-label={label} disabled={working} onClick={save}
                className={children ? "col-start-3 row-start-1 justify-self-end" : undefined}>
                {children ? <><Check aria-hidden="true" className="@min-[270px]/tile:hidden" />
                    <span className="hidden @min-[270px]/tile:inline">{label}</span></> : label}
            </Button>}
        </div>
    )
}
