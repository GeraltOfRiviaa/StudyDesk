import { useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { getNextEventOccurrence } from "@/api/eventsApi"
import { useUser } from "@/context/AuthContext"
import { containersKey } from "@/hooks/useContainers"
import { useLatestFormResult } from "@/hooks/useFormResults"
import { useItemPreview } from "@/hooks/useItemPreview"
import { useTagLookup } from "@/hooks/useTagLookup"
import { itemPreviewKey } from "@/lib/accountQueries"

const RECHECK_INTERVAL = 5 * 60_000
const EXPIRED_INTERVAL = 5_000

function occurrenceRefreshDelay(query) {
    const occurrence = query.state.data
    const untilStart = occurrence ? Date.parse(occurrence.start_time) - Date.now() : NaN
    // Allow time for the backend's inclusive cutoff to pass. A slower retry handles clock skew.
    if (query.state.status === "error" || !Number.isFinite(untilStart)) return RECHECK_INTERVAL
    return untilStart <= 0 ? EXPIRED_INTERVAL : Math.min(untilStart + 100, RECHECK_INTERVAL)
}

function useNextOccurrence(id, session, enabled) {
    return useQuery({
        queryKey: [...itemPreviewKey(session.userId, "event", id), "next-occurrence"],
        enabled: !!id && enabled,
        queryFn: async ({ signal }) => {
            const occurrence = await getNextEventOccurrence(id, { signal: AbortSignal.any([signal, session.signal]) })
            if (occurrence !== null) {
                if (occurrence?.event_id !== id || !Number.isFinite(Date.parse(occurrence.start_time)) ||
                    !occurrence.timezone) throw new Error("Unexpected next occurrence")
                // Intl throws for a timezone it cannot format.
                new Intl.DateTimeFormat(undefined, { timeZone: occurrence.timezone })
            }
            return occurrence
        },
        retry: false,
        // A breakpoint can remount a shortcut. Reuse its occurrence until the next scheduled check.
        staleTime: occurrenceRefreshDelay,
        refetchOnWindowFocus: "always",
        refetchOnReconnect: "always",
        refetchInterval: occurrenceRefreshDelay,
        refetchIntervalInBackground: false,
    })
}

function useOccurrenceExpired(start, receivedAt) {
    const [expired, setExpired] = useState(null)
    const time = Date.parse(start)
    useEffect(() => {
        if (!start) return
        let timer
        function check() {
            clearTimeout(timer)
            const remaining = time - Date.now()
            if (remaining <= 0) setExpired(start)
            else timer = setTimeout(check, Math.min(remaining, RECHECK_INTERVAL))
        }
        timer = setTimeout(check, 0)
        document.addEventListener("visibilitychange", check)
        return () => {
            clearTimeout(timer)
            document.removeEventListener("visibilitychange", check)
        }
    }, [start, time])
    return !!start && (expired === start || time <= receivedAt)
}

const isMissing = query => query.error instanceof Response && query.error.status === 404

export function useDashboardSingle({ type, item_id: id }, expanded) {
    const { session } = useUser()
    const queryClient = useQueryClient()
    const detail = useItemPreview(type, id)
    const score = useLatestFormResult(type === "form" ? id : null, session, expanded && !!detail.data && !detail.isError)
    const occurrence = useNextOccurrence(type === "event" ? id : null, session, expanded && !!detail.data && !detail.isError)
    const occurrenceExpired = useOccurrenceExpired(expanded && occurrence.data?.start_time, occurrence.dataUpdatedAt)
    const summary = type === "form" ? score : type === "event" ? occurrence : null
    const missingRead = isMissing(detail) ? detail.errorUpdatedAt :
        detail.data === null ? detail.dataUpdatedAt : expanded && summary && isMissing(summary) ? summary.errorUpdatedAt : 0
    const missing = !!id && !!missingRead
    const firstTag = detail.data?.tags?.[0]
    const tags = useTagLookup(firstTag && !missing && !detail.isError ? [firstTag] : [])

    useEffect(() => {
        if (!missing || session.signal.aborted) return
        // A hidden file can return 404 before cleanup finishes. Let the server settle its reference.
        void queryClient.invalidateQueries({ queryKey: containersKey(session), exact: true }, { cancelRefetch: false })
    }, [id, missing, missingRead, queryClient, session])

    return { detail, summary, occurrenceExpired, missing, color: tags.find(tag => tag.id === firstTag)?.color }
}
