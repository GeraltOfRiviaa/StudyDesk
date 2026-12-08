import { createContext, useCallback, useContext, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Temporal } from "@js-temporal/polyfill"
import { ChevronLeft, ChevronRight, Plus } from "lucide-react"
import { DayButton, TZDate } from "react-day-picker"
import { FilterButton } from "@/components/buttons/FilterButton"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useItemModal } from "@/context/ItemsModalContext"
import { calendarClock, useCalendarClock, useDashboardCalendar } from "@/hooks/useDashboardCalendar"
import { useDashboardListingHost } from "@/hooks/useDashboardListingHost"
import { useTagLookup } from "@/hooks/useTagLookup"
import { eligibleEventDate } from "@/lib/dashboardCalendar"
import { dashboardFilterControls } from "@/lib/dashboardSettings"
import { OccurrenceRequestLimit } from "@/lib/occurrencePages"
import { ListingDraftActions } from "./ListingControls"

const DayContents = createContext(null)
const utcDate = day => new TZDate(`${day}T12:00:00Z`, "UTC")
const dayString = value => value.toISOString().slice(0, 10)
const monthStart = day => Temporal.PlainDate.from(day).with({ day: 1 }).toString()
const weekdays = new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" })
const dayHeading = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" })
const monthName = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" })
const monthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" })
const selectClass = "h-8 min-w-0 rounded-md border bg-background px-1 text-sm focus-visible:outline-ring"

function CalendarNavigation({ title, month, changeMonth, today, filters, navigationRef }) {
    const [yearText, setYearText] = useState(null)
    const current = Temporal.PlainDate.from(month)
    const previous = current.year > 1 || current.month > 1
    const next = current.year < 9999 || current.month < 12

    function commitYear() {
        if (yearText === null) return
        const year = Number(yearText)
        if (/^\d{1,4}$/.test(yearText) && year >= 1 && year <= 9999) {
            changeMonth(current.with({ year }).toString())
        }
        setYearText(null)
    }

    return (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2 py-1" aria-label={`Navigate ${title}`}>
            <div className="flex items-center gap-1">
                <select ref={navigationRef} className={selectClass} value={current.month} aria-label="Month"
                    onChange={event => changeMonth(current.with({ month: Number(event.target.value) }).toString())}>
                    {Array.from({ length: 12 }, (_, index) => (
                        <option key={index + 1} value={index + 1}>
                            {monthName.format(utcDate(current.with({ month: index + 1 }).toString()))}
                        </option>
                    ))}
                </select>
                <Input size={4} className="h-8 w-14 px-1 text-center text-sm" aria-label="Year" inputMode="numeric"
                    maxLength={4} value={yearText ?? current.year} onChange={event => setYearText(event.target.value)}
                    onBlur={commitYear} onKeyDown={event => {
                        if (event.key === "Enter") commitYear()
                        if (event.key === "Escape") setYearText(null)
                    }} />
            </div>
            <div className="flex items-center gap-1">
                <Button type="button" size="icon-sm" variant="outline" aria-label="Previous month" disabled={!previous}
                    onClick={() => changeMonth(current.subtract({ months: 1 }).toString())}><ChevronLeft /></Button>
                <Button type="button" size="sm" variant="outline" onClick={today}>Today</Button>
                <Button type="button" size="icon-sm" variant="outline" aria-label="Next month" disabled={!next}
                    onClick={() => changeMonth(current.add({ months: 1 }).toString())}><ChevronRight /></Button>
                <FilterButton size="sm" compact tagOnly disabled={filters.disabled}
                    selectedTags={filters.draft.filter_tags} match={filters.draft.filter_match}
                    onTagsChange={filters.setTags} onMatchChange={filters.setMatch} onReset={filters.reset} />
            </div>
        </div>
    )
}

function EventDot({ color, today = false }) {
    // A tag color can match the calendar surface. The text-colored ring keeps the marker visible.
    return <span aria-hidden="true" data-event-dot
        className={`inline-block size-1.5 shrink-0 rounded-full ring-1 ring-current ${today ? "bg-primary-foreground" : "bg-primary"}`}
        style={color ? { backgroundColor: color } : undefined} />
}

function CalendarDayButton({ day, modifiers, children, ...props }) {
    const { rows, colorFor, expanded, capacity, ready } = useContext(DayContents)
    const occurrences = rows?.get(day.isoDate)?.occurrences ?? []
    const total = occurrences.length
    // Reserve room for the overflow count only on days that need it.
    const visible = total > capacity && expanded ? capacity - 1 : capacity
    const hidden = Math.max(0, total - visible)
    return (
        <DayButton {...props} day={day} modifiers={modifiers} data-calendar-day={day.isoDate}
            aria-haspopup="dialog" aria-current={modifiers.today ? "date" : undefined}
            aria-label={ready ? `${props["aria-label"]}, ${total} ${total === 1 ? "event" : "events"}` : props["aria-label"]}>
            <span className="shrink-0 text-xs font-medium">{children}</span>
            <span aria-hidden="true" className={expanded ? "grid w-full min-w-0 gap-0.5" : "flex w-full min-w-0 items-center justify-center gap-0.5"}>
                {occurrences.slice(0, visible).map(({ item }) => (
                    <span key={`${item.event_id}:${item.start_time}`} className="flex min-w-0 items-center gap-1">
                        <EventDot color={colorFor(item)} today={modifiers.today} />
                        {expanded && <span className="truncate text-[11px] leading-3" title={item.title}>{item.title}</span>}
                    </span>
                ))}
                {hidden > 0 && <span data-calendar-overflow className="min-w-0 truncate text-[10px] leading-3">+{hidden}</span>}
            </span>
        </DayButton>
    )
}

function CalendarWeekday({ children, ...props }) {
    return (
        <th {...props}>
            <span aria-hidden="true" className="@min-[440px]/tile:hidden">{Array.from(children)[0]}</span>
            <span aria-hidden="true" className="hidden @min-[440px]/tile:inline @min-[720px]/tile:hidden">{children.slice(0, 3)}</span>
            <span aria-hidden="true" className="hidden @min-[720px]/tile:inline">{children}</span>
        </th>
    )
}

function CalendarWeekdays(props) {
    // DayPicker hides its weekday row by default. Keep the column labels in the accessible grid.
    return <thead><tr {...props} /></thead>
}

const dayComponents = { DayButton: CalendarDayButton, Weekday: CalendarWeekday, Weekdays: CalendarWeekdays }
const formatters = { formatWeekdayName: date => weekdays.format(date) }
const calendarClasses = {
    month_caption: "sr-only",
    months: "w-full",
    month_grid: "w-full table-fixed border-separate border-spacing-x-0.5 border-spacing-y-0.5",
    weekday: "h-6 overflow-hidden truncate rounded-sm bg-muted px-0.5 text-center text-xs font-medium text-muted-foreground",
    day: "rounded-md p-0.5",
    day_button: "flex h-[var(--calendar-row-height)] w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md border bg-card px-0.5 text-card-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
    today: "[&>button]:bg-primary [&>button:hover]:bg-primary [&>button]:text-primary-foreground",
}

function occurrenceTime({ start, end }, day, formatter) {
    const show = value => formatter.format(value.epochMilliseconds)
    if (!end) return show(start)
    const continues = Temporal.Instant.compare(start, day.start) < 0
    const carriesOver = Temporal.Instant.compare(end, day.end) > 0
    if (continues && carriesOver) return "Continues throughout the day"
    if (continues) return Temporal.Instant.compare(end, day.end) === 0 ? "Continues until midnight" : `Continues until ${show(end)}`
    if (carriesOver) return `${show(start)} · continues the next day`
    const endLabel = end.equals(day.end) ? "midnight" : show(end)
    return `${show(start)} – ${endLabel}`
}

function CalendarDayDialog({ open, date, day, query, timezone, colorFor, close, complete, selectEvent, finalFocus }) {
    const formatter = new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: timezone })
    return (
        <Dialog open={open} onOpenChange={state => { if (!state) close() }} onOpenChangeComplete={complete}>
            <DialogContent className="flex max-h-[85dvh] flex-col gap-3" finalFocus={finalFocus}>
                <DialogTitle className="pr-10">{date && dayHeading.format(utcDate(date))}</DialogTitle>
                <DialogDescription>Occurrences in {timezone}</DialogDescription>
                <div className="min-h-0 overflow-y-auto">
                    {query.isError ? <p role="status">Could not load this day. Retry from the calendar.</p> :
                        !day ? <p role="status">Loading occurrences…</p> :
                            !day.occurrences.length ? <p>No events on this day.</p> : (
                                <ul className="grid gap-1">
                                    {day.occurrences.map(occurrence => {
                                        const { item } = occurrence
                                        return (
                                            <li key={`${item.event_id}:${item.start_time}`}>
                                                <button type="button" onClick={() => selectEvent(item.event_id)}
                                                    className="flex w-full cursor-pointer items-start gap-2 rounded-md p-2 text-left hover:bg-accent focus-visible:outline-ring">
                                                    <span className="mt-1.5"><EventDot color={colorFor(item)} /></span>
                                                    <span className="min-w-0">
                                                        <span className="block wrap-break-word font-medium">{item.title}</span>
                                                        <span className="text-xs text-muted-foreground">{occurrenceTime(occurrence, day, formatter)}</span>
                                                    </span>
                                                </button>
                                            </li>
                                        )
                                    })}
                                </ul>
                            )}
                </div>
            </DialogContent>
        </Dialog>
    )
}

export function DashboardCalendar({ item, slot, listingDrafts, working }) {
    const { today, timezone } = useCalendarClock()
    const [month, setMonth] = useState(() => monthStart(today))
    const [selected, setSelected] = useState(null)
    const [dayOpen, setDayOpen] = useState(false)
    const eventToOpen = useRef(null)
    const dayTrigger = useRef(null)
    const navigationRef = useRef(null)
    const { openItem } = useItemModal()
    const filters = dashboardFilterControls(item, listingDrafts, working)
    const { draft } = filters
    const { model, query } = useDashboardCalendar(month, timezone, draft, !!slot)
    const { host, onScroll } = useDashboardListingHost(slot, month)
    const tags = useTagLookup((query.data?.rows ?? []).map(row => row.tags?.[0]).filter(Boolean))
    const colors = new Map(tags.map(tag => [tag.id, tag.color]))
    const colorFor = occurrence => colors.get(occurrence.tags?.[0])

    const [size, setSize] = useState({ width: 0, height: 0 })
    const measure = useCallback(node => {
        if (!node) return
        const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setSize({ width, height }))
        observer.observe(node)
        return () => observer.disconnect()
    }, [])
    const rowHeight = Math.max(34, Math.floor((size.height - 30) / model.weeks) - 6)
    const expanded = size.width >= 560 && rowHeight >= 56
    const capacity = expanded ? Math.min(3, Math.floor((rowHeight - 22) / 15)) : size.width >= 440 ? 3 : size.width >= 300 ? 2 : 1
    const weekStart = Temporal.PlainDate.from(today).subtract({ days: Temporal.PlainDate.from(today).dayOfWeek - 1 })
    const weekEnd = weekStart.add({ days: 6 }).toString()
    const ready = query.isSuccess && !!query.data

    function changeMonth(value) {
        if (value !== month) {
            setMonth(value)
            setSelected(null)
            setDayOpen(false)
        }
    }

    return createPortal(
        <>
            <CalendarNavigation title={item.title} month={month} changeMonth={changeMonth}
                today={() => changeMonth(monthStart(calendarClock().today))} filters={filters} navigationRef={navigationRef} />
            <div ref={measure} data-listing-scroll data-calendar-scroll onScroll={onScroll}
                data-calendar-presentation={expanded ? "expanded" : "compact"}
                className="min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-gutter:stable]"
                style={{ "--calendar-row-height": `${rowHeight}px` }}>
                {query.isError ? (
                    <div className="space-y-2 p-2 text-center text-sm" role="status">
                        <p>{query.error instanceof OccurrenceRequestLimit
                            ? "Could not load the full month. Try narrower filters or retry."
                            : "Could not load the calendar. Try narrower filters or retry."}</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => query.refetch({ cancelRefetch: false })}
                            disabled={query.isFetching}>Retry</Button>
                    </div>
                ) : (
                    <DayContents.Provider value={{ rows: query.data?.days, colorFor, expanded, capacity, ready }}>
                        {query.isPending && <Spinner aria-label="Loading occurrences" className="mx-auto my-1" />}
                        {ready && !query.data.rows.length && <p className="text-center text-xs text-muted-foreground">No events this month</p>}
                        <Calendar timeZone="UTC" month={utcDate(month)} today={utcDate(today)} weekStartsOn={1}
                            aria-label={monthLabel.format(utcDate(month))} onMonthChange={date => changeMonth(monthStart(dayString(date)))}
                            startMonth={utcDate("0001-01-01")} endMonth={utcDate("9999-12-01")}
                            hideNavigation components={dayComponents} classNames={calendarClasses} formatters={formatters}
                            modifiers={{ currentWeek: date => dayString(date) >= weekStart.toString() && dayString(date) <= weekEnd }}
                            modifiersClassNames={{ currentWeek: "bg-muted" }}
                            onDayClick={(date, _modifiers, event) => {
                                setSelected(dayString(date))
                                dayTrigger.current = event.currentTarget
                                setDayOpen(true)
                            }} />
                    </DayContents.Provider>
                )}
            </div>
            <footer data-dashboard-listing-footer className="@container/listing-footer shrink-0 border-t px-2 py-1">
                {filters.message && <p role="status" title={filters.message} className="truncate text-center text-xs">{filters.message}</p>}
                <ListingDraftActions listing={filters}>
                    <Button type="button" size="icon-sm" className="col-start-2 row-start-1" disabled={filters.disabled}
                        aria-label={`Add event to ${item.title}`}
                        onClick={() => openItem("event", null, "create", {
                            initialTagIds: draft.filter_tags, initialDate: eligibleEventDate(selected, month, calendarClock().today),
                        })}><Plus aria-hidden="true" /></Button>
                </ListingDraftActions>
            </footer>
            <CalendarDayDialog open={dayOpen} date={selected} day={query.data?.days.get(selected)}
                query={query} timezone={timezone} colorFor={colorFor} close={() => setDayOpen(false)}
                finalFocus={() => eventToOpen.current ? false : dayTrigger.current?.isConnected ? dayTrigger.current : navigationRef.current}
                selectEvent={id => { eventToOpen.current = id; setDayOpen(false) }}
                complete={open => {
                    if (open || !eventToOpen.current) return
                    const id = eventToOpen.current
                    eventToOpen.current = null
                    openItem("event", id)
                }} />
        </>,
        host,
    )
}
