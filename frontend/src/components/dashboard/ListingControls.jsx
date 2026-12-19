import { useTranslation } from "react-i18next"
import { createPortal } from "react-dom"
import { Check, Plus, X } from "lucide-react"
import { FilterButton } from "@/components/buttons/FilterButton"
import { Search } from "@/components/searches/Search"
import { Button } from "@/components/ui/button"
import { useItemModal } from "@/context/ItemsModalContext"

export function ListingToolbar({ title, listing, children }) {
    const { t } = useTranslation()
    const { draft, disabled } = listing
    return (
        <div className="flex shrink-0 items-center gap-1 px-2 py-1" data-tour="listing-toolbar">
            <Search value={draft.filter_query} onChange={listing.setSearch}
                label={t("dashboard:searchContainer", { title })} placeholder={t("dashboard:filterTitle")} maxLength={150} compact disabled={disabled} />
            {children}
            <FilterButton size="sm" compact disabled={disabled} selectedTags={draft.filter_tags}
                match={draft.filter_match} sort={draft.sort} order={draft.order}
                onTagsChange={listing.setTags} onMatchChange={listing.setMatch}
                onSortChange={listing.setSort} onOrderChange={listing.setOrder} onReset={listing.reset} />
        </div>
    )
}

export function ListingAddButton({ item, slot, disabled, initialTagIds, getInitialDate }) {
    const { t } = useTranslation()
    const { openItem } = useItemModal()
    if (!slot) return null
    // Render in the tile header while the listing retains its filter and calendar state.
    return createPortal(
        <Button type="button" size="icon-sm" disabled={disabled} data-tour="listing-add"
            aria-label={t(item.view === "calendar" ? "dashboard:addEventTo" : "dashboard:addItemTo", { title: item.title })}
            onClick={() => openItem(item.type, null, "create", { initialTagIds, initialDate: getInitialDate?.() })}>
            <Plus aria-hidden="true" />
        </Button>,
        slot,
    )
}

export function ListingFooter({ listing, status }) {
    const { t } = useTranslation()
    const { dirty, unresolved, working, cancel, save } = listing
    const active = dirty || unresolved
    const label = unresolved ? t("dashboard:checkSettings") : t("dashboard:saveFilters")
    if (!active && !status) return null
    return (
        <footer data-dashboard-listing-footer className="@container/listing-footer flex min-h-7 shrink-0 items-center gap-1 px-2 py-0.5">
            <div className="min-w-0 flex-1">{status}</div>
            {active && <Button type="button" size="xs" variant="outline" aria-label={t("shared:cancel")} disabled={working} onClick={cancel}>
                <X aria-hidden="true" className="@min-[254px]/listing-footer:hidden" />
                <span className="hidden @min-[254px]/listing-footer:inline">{t("shared:cancel")}</span>
            </Button>}
            {active && <Button type="button" size="xs" aria-label={label} disabled={working} onClick={save}>
                <Check aria-hidden="true" className="@min-[254px]/listing-footer:hidden" />
                <span className="hidden @min-[254px]/listing-footer:inline">{label}</span>
            </Button>}
        </footer>
    )
}
