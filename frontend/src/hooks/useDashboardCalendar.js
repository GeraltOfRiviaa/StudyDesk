import { useEffect, useMemo, useState } from "react"
import { Temporal } from "@js-temporal/polyfill"
import { useQuery } from "@tanstack/react-query"
import { fetchEventOccurrences } from "@/api/eventsApi"
import { useUser } from "@/context/AuthContext"
import { calendarQueryKey } from "@/lib/accountQueries"
import { calendarMonth, groupCalendarOccurrences, loadCalendarMonth } from "@/lib/dashboardCalendar"
import { browserTimezone } from "@/lib/eventFields"
import { OccurrenceRequestLimit } from "@/lib/occurrencePages"

export function calendarClock() {
    const timezone = browserTimezone()
    const date = Temporal.Now.plainDateISO(timezone)
    return { timezone, today: date.toString() }
}

export function useCalendarClock() {
    const [clock, setClock] = useState(calendarClock)
    useEffect(() => {
        let timer
        function update() {
            clearTimeout(timer)
            const next = calendarClock()
            setClock(previous => previous.today === next.today && previous.timezone === next.timezone ? previous : next)
            const midnight = Temporal.PlainDate.from(next.today).add({ days: 1 }).toZonedDateTime(next.timezone)
            timer = setTimeout(update, Math.max(100, midnight.epochMilliseconds - Date.now()))
        }
        timer = setTimeout(update, 0)
        document.addEventListener("visibilitychange", update)
        window.addEventListener("focus", update)
        return () => {
            clearTimeout(timer)
            document.removeEventListener("visibilitychange", update)
            window.removeEventListener("focus", update)
        }
    }, [])
    return clock
}

export function useDashboardCalendar(month, timezone, draft, enabled) {
    const { session } = useUser()
    const model = useMemo(() => calendarMonth(month, timezone), [month, timezone])
    const tags = [...new Set(draft.filter_tags)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
    const match = draft.filter_match
    const query = useQuery({
        queryKey: [...calendarQueryKey(session.userId), session.version, timezone, month, tags, match],
        enabled: enabled && !session.signal.aborted,
        queryFn: async ({ signal }) => {
            const rows = await loadCalendarMonth(fetchEventOccurrences, model, {
                signal: AbortSignal.any([signal, session.signal]), tags, match,
            })
            return { rows, days: groupCalendarOccurrences(model.days, rows) }
        },
        retry: false,
        refetchOnWindowFocus: active => active.state.error instanceof OccurrenceRequestLimit ? false : "always",
        refetchOnReconnect: active => !(active.state.error instanceof OccurrenceRequestLimit),
    })
    return { model, query }
}
