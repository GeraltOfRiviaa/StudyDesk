import { createContext, useCallback, useContext, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Temporal } from "@js-temporal/polyfill"
import { ChevronDown, ChevronLeft, ChevronRight, Plus } from "lucide-react"
import { DayButton, TZDate, Week } from "react-day-picker"
import { FilterButton } from "@/components/buttons/FilterButton"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { FieldPopover } from "@/components/ui/field-popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { useItemModal } from "@/context/ItemsModalContext"
import { calendarClock, useCalendarClock, useDashboardCalendar } from "@/hooks/useDashboardCalendar"
import { useDashboardListingHost } from "@/hooks/useDashboardListingHost"
import { useTagLookup } from "@/hooks/useTagLookup"
import { eligibleEventDate } from "@/lib/dashboardCalendar"
import { dashboardFilterControls } from "@/lib/dashboardSettings"
import { OccurrenceRequestLimit } from "@/lib/occurrencePages"
import { ListingDraftActions } from "./ListingControls"
import "./dashboardCalendar.css"

const DayContents = createContext(null)
const utcDate = day => new TZDate(`${day}T12:00:00Z`, "UTC")
const dayString = value => value.toISOString().slice(0, 10)
const monthStart = day => Temporal.PlainDate.from(day).with({ day: 1 }).toString()
const weekdays = new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" })
const dayHeading = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" })
const monthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" })

function monthOptions(format) {
    const formatter = new Intl.DateTimeFormat(undefined, { month: format, timeZone: "UTC" })
    return Array.from({ length: 12 }, (_, index) => {
        const value = String(index + 1)
        return { value, label: formatter.format(new Date(Date.UTC(2000, index, 1))) }
    })
}

const longMonths = monthOptions("long")
const shortMonths = monthOptions("short")

function CalendarYearPicker({ year, onSelect }) {
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState("")
    const value = search.trim()
    // Keep the list small while allowing a direct jump to any supported year.
    const first = Math.max(1, Math.min(year - 10, 9979))
    const years = !value ? Array.from({ length: 21 }, (_, index) => first + index)
        : /^\d{1,4}$/.test(value) && Number(value) >= 1 ? [Number(value)] : []

    return (
        <FieldPopover title="Choose year" open={open} onOpenChange={next => {
            if (next) setSearch("")
            setOpen(next)
        }} trigger={<Button variant="ghost" size="sm" aria-label="Year" aria-description={String(year)} className="w-16 justify-between px-1.5">
            {year}<ChevronDown aria-hidden="true" />
        </Button>}>
            <Command label="Choose year" shouldFilter={false} className="w-36">
                <CommandInput aria-label="Search year" inputMode="numeric" value={search} onValueChange={setSearch} />
                <CommandList>
                    <CommandEmpty>Enter a year from 1 to 9999.</CommandEmpty>
                    {years.map(option => (
                        <CommandItem key={option} value={String(option)} data-checked={option === year} onSelect={() => {
                            onSelect(option)
                            setOpen(false)
                        }}>{option}</CommandItem>
                    ))}
                </CommandList>
            </Command>
        </FieldPopover>
    )
}

function CalendarNavigation({ title, month, mobile, changeMonth, today, filters, navigationRef }) {
    const current = Temporal.PlainDate.from(month)
    const months = mobile ? shortMonths : longMonths
    const previous = current.year > 1 || current.month > 1
    const next = current.year < 9999 || current.month < 12

    return (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2 py-1" role="group" aria-label={`Navigate ${title}`}>
            <div className="flex items-center gap-1">
                <Select items={months} value={String(current.month)} modal={false} onValueChange={value => {
                    if (value) changeMonth(current.with({ month: Number(value) }).toString())
                }}>
                    <SelectTrigger ref={navigationRef} aria-label="Month" aria-description={months[current.month - 1].label}
                        className={mobile ? "w-16" : "w-28"}>
                        <SelectValue className="truncate" />
                    </SelectTrigger>
                    <SelectContent>
                        {months.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                    </SelectContent>
                </Select>
                <CalendarYearPicker year={current.year} onSelect={year => changeMonth(current.with({ year }).toString())} />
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
    const { rows, colorFor, previewLimit, ready } = useContext(DayContents)
    const occurrences = rows?.get(day.isoDate)?.occurrences ?? []
    const total = occurrences.length
    const hidden = Math.max(0, total - previewLimit)
    return (
        <DayButton {...props} day={day} modifiers={modifiers} data-calendar-day={day.isoDate}
            aria-haspopup="dialog" aria-current={modifiers.today ? "date" : undefined}
            aria-label={ready ? `${props["aria-label"]}, ${total} ${total === 1 ? "event" : "events"}` : props["aria-label"]}>
            <span className="shrink-0 text-xs leading-4 font-medium">{children}</span>
            <span aria-hidden="true" className="flex w-full min-w-0 flex-wrap items-center justify-center gap-x-1 gap-y-0.5 @min-[720px]/dashboard-calendar:gap-x-2">
                {occurrences.slice(0, previewLimit).map(({ item }) => (
                    <EventDot key={`${item.event_id}:${item.start_time}`} color={colorFor(item)} today={modifiers.today} />
                ))}
                {hidden > 0 && <span data-calendar-overflow className="w-full whitespace-nowrap text-center text-[10px] leading-3">+{hidden}</span>}
            </span>
        </DayButton>
    )
}

function CalendarWeek({ week, ...props }) {
    const { weekStart, weekEnd } = useContext(DayContents)
    const current = week.days.some(day => !day.outside && day.isoDate >= weekStart && day.isoDate <= weekEnd)
    return <Week {...props} week={week} data-current-week={current || undefined} />
}

function CalendarWeekday({ children, ...props }) {
    return (
        <th {...props}>
            <span aria-hidden="true" className="block truncate rounded-md border bg-card px-0.5 leading-4">
                <span className="@min-[440px]/dashboard-calendar:hidden">{Array.from(children)[0]}</span>
                <span className="hidden @min-[440px]/dashboard-calendar:inline @min-[720px]/dashboard-calendar:hidden">{children.slice(0, 3)}</span>
                <span className="hidden @min-[720px]/dashboard-calendar:inline">{children}</span>
            </span>
        </th>
    )
}

function CalendarWeekdays(props) {
    // DayPicker hides its weekday row by default. Keep the column labels in the accessible grid.
    return <thead><tr {...props} /></thead>
}

const dayComponents = { DayButton: CalendarDayButton, Week: CalendarWeek, Weekday: CalendarWeekday, Weekdays: CalendarWeekdays }
const formatters = { formatWeekdayName: date => weekdays.format(date) }
const calendarClasses = {
    month_caption: "sr-only",
    months: "w-full",
    month_grid: "w-full table-fixed border-separate border-spacing-0",
    weekday: "dashboard-calendar-weekday h-6 overflow-hidden truncate px-0.5 text-center text-xs font-medium text-muted-foreground",
    week: "dashboard-calendar-week",
    day: "p-0.5",
    day_button: "dashboard-calendar-day flex w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md border bg-card px-0.5 text-card-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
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

export function DashboardCalendar({ item, slot, listingDrafts, working, breakpoint }) {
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
    const { query } = useDashboardCalendar(month, timezone, draft, !!slot)
    const { host, onScroll } = useDashboardListingHost(slot, month)
    const tags = useTagLookup((query.data?.rows ?? []).map(row => row.tags?.[0]).filter(Boolean))
    const colors = new Map(tags.map(tag => [tag.id, tag.color]))
    const colorFor = occurrence => colors.get(occurrence.tags?.[0])

    const [previewLimit, setPreviewLimit] = useState(1)
    const measure = useCallback(node => {
        if (!node) return
        // Match the weekday label thresholds so both adapt to the same calendar content width.
        const observer = new ResizeObserver(([{ contentRect: { width } }]) => {
            setPreviewLimit(width >= 720 ? 3 : width >= 440 ? 2 : 1)
        })
        observer.observe(node)
        return () => observer.disconnect()
    }, [])
    const mobile = breakpoint === "mobile"
    const localToday = Temporal.PlainDate.from(today)
    const weekStart = localToday.subtract({ days: localToday.dayOfWeek - 1 })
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
            <CalendarNavigation title={item.title} month={month} mobile={mobile} changeMonth={changeMonth}
                today={() => changeMonth(monthStart(calendarClock().today))} filters={filters} navigationRef={navigationRef} />
            <div ref={measure} data-listing-scroll data-calendar-scroll onScroll={onScroll}
                className="dashboard-calendar-scroll min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-gutter:stable]">
                <div className="flex h-5 items-center justify-center text-xs text-muted-foreground" role="status">
                    {query.isPending && <Spinner aria-label="Loading occurrences" className="size-3" />}
                    {ready && !query.data.rows.length && "No events this month"}
                </div>
                {query.isError ? (
                    <div className="dashboard-calendar-error space-y-2 p-2 text-center text-sm" role="status">
                        <p>{query.error instanceof OccurrenceRequestLimit
                            ? "Could not load the full month. Try narrower filters or retry."
                            : "Could not load the calendar. Try narrower filters or retry."}</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => query.refetch({ cancelRefetch: false })}
                            disabled={query.isFetching}>Retry</Button>
                    </div>
                ) : (
                    <DayContents.Provider value={{ rows: query.data?.days, colorFor, previewLimit, ready,
                        weekStart: weekStart.toString(), weekEnd }}>
                        <Calendar timeZone="UTC" month={utcDate(month)} today={utcDate(today)} weekStartsOn={1}
                            aria-label={monthLabel.format(utcDate(month))} onMonthChange={date => changeMonth(monthStart(dayString(date)))}
                            startMonth={utcDate("0001-01-01")} endMonth={utcDate("9999-12-01")}
                            fixedWeeks hideNavigation components={dayComponents} classNames={calendarClasses} formatters={formatters}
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
