import { CalendarDays, GripVertical, LayoutGrid, Plus, Settings, Table2, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useItemModal } from "@/context/ItemsModalContext"
import { DashboardSingle } from "./DashboardSingle"

function ContainerFrame({ title, Icon, headerActions, children, footer, listing = false }) {
    return (
        <article className="@container/tile flex h-full flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
            <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2 @min-[360px]/tile:px-4">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <h2 className="min-w-0 flex-1 truncate font-semibold" title={title}>{title}</h2>
                {headerActions}
            </header>
            <div className={listing ? "min-h-0 flex-1 overflow-hidden" : "min-h-0 flex-1 overflow-auto"}>{children}</div>
            {footer && <footer className="shrink-0 border-t px-3 py-2">{footer}</footer>}
        </article>
    )
}

function ViewPlaceholder({ children }) {
    return (
        <div className="grid min-h-full place-content-center px-3 py-2 text-center text-sm text-muted-foreground">
            {children}
        </div>
    )
}

function TableView({ item, actions, slot }) {
    return (
        <ContainerFrame title={item.title} Icon={Table2} headerActions={actions} listing>
            {slot}
        </ContainerFrame>
    )
}

function CatalogView({ item, actions, slot }) {
    return (
        <ContainerFrame title={item.title} Icon={LayoutGrid} headerActions={actions} listing>
            {slot}
        </ContainerFrame>
    )
}

function CalendarView({ item, actions }) {
    return (
        <ContainerFrame title={item.title} Icon={CalendarDays} headerActions={actions}>
            <ViewPlaceholder>Calendar view coming soon.</ViewPlaceholder>
        </ContainerFrame>
    )
}

const views = { table: TableView, catalog: CatalogView, single: DashboardSingle, calendar: CalendarView }

export function DashboardContainer({ item, editing, disabled, grip, onSettings, onRemove, slot, initialTagIds }) {
    const View = views[item.view]
    const { openItem } = useItemModal()
    const actions = (
        <div className="flex shrink-0 items-center gap-1">
            {editing && (
                <Button type="button" size="icon-sm" variant="outline" aria-label={`Move or resize ${item.title}`}
                    title="Drag to move. Use arrow keys to move or Shift+arrow to resize."
                    data-dashboard-grip disabled={disabled} {...grip}>
                    <GripVertical aria-hidden="true" />
                </Button>
            )}
            {item.view === "table" && (
                <Button type="button" size="icon-sm" aria-label={`Add item to ${item.title}`} disabled={disabled}
                    onClick={() => openItem(item.type, null, "create", { initialTagIds })}>
                    <Plus aria-hidden="true" />
                </Button>
            )}
            <Button type="button" size="icon-sm" variant="default" aria-label={`Settings for ${item.title}`}
                disabled={disabled} onClick={onSettings}>
                <Settings aria-hidden="true" />
            </Button>
            {editing && (
                <Button type="button" size="icon-sm" variant="destructive" aria-label={`Remove ${item.title}`}
                    disabled={disabled} onClick={onRemove}>
                    <Trash2 aria-hidden="true" />
                </Button>
            )}
        </div>
    )
    return <View item={item} actions={actions} slot={slot} editing={editing} disabled={disabled} onSettings={onSettings} />
}
