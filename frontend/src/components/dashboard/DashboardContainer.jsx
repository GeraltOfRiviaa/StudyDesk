import { useTranslation } from "react-i18next"
import { CalendarDays, GripVertical, LayoutGrid, Settings, Table2, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { hasFilterDraft, MAX_CONTAINER_TEXT } from "@/lib/dashboardSettings"
import { DashboardSingle } from "./DashboardSingle"

export function ContainerTitleInput({ title, value, onChange, disabled }) {
    const { t } = useTranslation()
    return <Input aria-label={t("dashboard:titleForContainer", { title })} aria-invalid={!value.trim() || undefined}
        required maxLength={MAX_CONTAINER_TEXT} value={value} onChange={event => onChange(event.target.value)}
        disabled={disabled} className="h-8 min-w-0 flex-1 rounded-md bg-background px-2 font-semibold" />
}

function ContainerFrame({ title, titleInput, Icon, headerActions, children, footer, listing = false }) {
    return (
        <article className="@container/tile flex h-full flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
            <header className="flex shrink-0 items-center gap-2 border-b py-2 ps-3 pe-2 @min-[360px]/tile:ps-4">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                {titleInput ?? <h2 className="min-w-0 flex-1 truncate font-semibold" title={title}>{title}</h2>}
                {headerActions}
            </header>
            <div className={listing ? "min-h-0 flex-1 overflow-hidden" : "min-h-0 flex-1 overflow-auto"}>{children}</div>
            {footer && <footer className="shrink-0 border-t px-3 py-2">{footer}</footer>}
        </article>
    )
}

function TableView({ item, titleInput, actions, slot }) {
    return (
        <ContainerFrame title={item.title} titleInput={titleInput} Icon={Table2} headerActions={actions} listing>
            {slot}
        </ContainerFrame>
    )
}

function CatalogView({ item, titleInput, actions, slot }) {
    return (
        <ContainerFrame title={item.title} titleInput={titleInput} Icon={LayoutGrid} headerActions={actions} listing>
            {slot}
        </ContainerFrame>
    )
}

function CalendarView({ item, titleInput, actions, slot }) {
    return (
        <ContainerFrame title={item.title} titleInput={titleInput} Icon={CalendarDays} headerActions={actions} listing>
            {slot}
        </ContainerFrame>
    )
}

const views = { table: TableView, catalog: CatalogView, single: DashboardSingle, calendar: CalendarView }

export function DashboardContainer({ item, breakpoint, editing, disabled, grip, onSettings, onRemove, slot, headerSlot,
    titleValue, onRename }) {
    const { t } = useTranslation()
    const View = views[item.view]
    const single = item.view === "single"
    const actions = (
        <div className="flex shrink-0 items-center gap-1">
            {editing && (
                <Button type="button" size="icon-sm" variant={single ? "overlay-primary" : "outline"} aria-label={t("dashboard:moveResize", { title: item.title })}
                    title={t("dashboard:dragInstructions")}
                    data-dashboard-grip disabled={disabled} {...grip}>
                    <GripVertical aria-hidden="true" />
                </Button>
            )}
            {single && !editing && (
                <Button type="button" size="icon-sm" variant="overlay" aria-label={t("dashboard:settingsFor", { title: item.title })}
                    data-tour="single-settings"
                    disabled={disabled} onClick={onSettings}>
                    <Settings variant="secondary" aria-hidden="true" />
                </Button>
            )}
            {editing && (
                <Button type="button" size="icon-sm" variant={single ? "overlay-destructive" : "destructive"}
                    aria-label={t("dashboard:removeNamed", { title: item.title })}
                    disabled={disabled} onClick={onRemove}>
                    <Trash2 aria-hidden="true" />
                </Button>
            )}
            {headerSlot}
        </div>
    )
    const { w, h } = item.layout[breakpoint]
    const titleInput = editing && hasFilterDraft(item.view)
        ? <ContainerTitleInput title={item.title} value={titleValue} onChange={onRename} disabled={disabled} />
        : undefined
    return <View item={item} compact={w === 1 && h === 1} actions={actions} slot={slot}
        titleInput={titleInput} editing={editing} disabled={disabled} onSettings={onSettings} />
}
