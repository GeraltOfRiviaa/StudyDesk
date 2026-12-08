import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { getFormResult, listFormResults, resetFormResults } from "@/api/formsApi"
import { readFormResult, readResultPage, resultStatistics, uniqueFormResults } from "@/lib/formResults"

const formResultsKey = (session, formId) => ["form-results", session.userId, formId]
const readOptions = { retry: false, gcTime: 0, refetchOnReconnect: false }
const accountSignal = (signal, session) => AbortSignal.any([signal, session.signal])

export async function refreshFormResults(queryClient, session, formId) {
    if (session.signal.aborted) return
    const queryKey = formResultsKey(session, formId)
    await queryClient.cancelQueries({ queryKey })
    if (session.signal.aborted) return
    queryClient.removeQueries({ queryKey, type: "inactive" })
    // Reset active history to its initial page so old cursors cannot repopulate invalidated rows.
    await queryClient.resetQueries({ queryKey, type: "active" })
}

class HistoryCursorError extends Error {}

export async function fetchResultPage(formId, continuation, signal) {
    try {
        const page = readResultPage(await listFormResults(formId, { cursor: continuation?.cursor, signal }), formId)
        if (continuation && page.results_revision !== continuation.revision) {
            throw new HistoryCursorError("Result history changed")
        }
        return page
    } catch (error) {
        if (continuation && error instanceof Response && error.status === 422) {
            throw new HistoryCursorError("Result history cursor was rejected", { cause: error })
        }
        throw error
    }
}

export function nextResultPage(page, pageParams) {
    const cursor = page?.next_cursor
    if (page?.has_more && cursor && !pageParams.some(param => param?.cursor === cursor)) {
        return { cursor, revision: page.results_revision }
    }
}

export function useFormResultHistory(formId, session, paused = false) {
    const [scan, setScan] = useState(0)
    const { data, error, hasNextPage, fetchNextPage, fetchStatus, isError, isFetchNextPageError, refetch } = useInfiniteQuery({
        ...readOptions,
        queryKey: [...formResultsKey(session, formId), "history", scan],
        queryFn: ({ pageParam, signal }) => fetchResultPage(formId, pageParam, accountSignal(signal, session)),
        initialPageParam: null,
        getNextPageParam: (page, _pages, _param, pageParams) => nextResultPage(page, pageParams),
        // A complete pass belongs to this visit. Explicit refreshes start a new pass.
        refetchOnMount: "always",
    })
    const lastPage = data?.pages.at(-1)
    const badCursor = error instanceof HistoryCursorError || (!!lastPage?.has_more && !hasNextPage)
    useEffect(() => {
        if (!paused && !badCursor && !isError && hasNextPage && fetchStatus === "idle") {
            // Only one continuation runs at a time, even if a refresh interrupts the scan.
            void fetchNextPage({ cancelRefetch: false })
        }
    }, [paused, badCursor, isError, hasNextPage, fetchStatus, fetchNextPage])

    const items = useMemo(() => uniqueFormResults(data?.pages ?? []), [data])
    const complete = lastPage && !lastPage.has_more && !isError && fetchStatus === "idle"
    const statistics = useMemo(() => complete ? resultStatistics(items) : null, [complete, items])
    return {
        items, statistics, complete, badCursor, error, fetchStatus, isFetchNextPageError,
        revision: lastPage?.results_revision,
        reload: () => setScan(value => value + 1),
        retry: () => isFetchNextPageError ? fetchNextPage({ cancelRefetch: false }) : refetch({ cancelRefetch: false }),
    }
}

export function useFormResult(formId, responseId, session) {
    return useQuery({
        ...readOptions,
        refetchOnMount: "always",
        queryKey: [...formResultsKey(session, formId), "detail", responseId],
        queryFn: async ({ signal }) =>
            readFormResult(await getFormResult(formId, responseId, { signal: accountSignal(signal, session) }), formId, responseId),
    })
}

export function useLatestFormResult(formId, session, enabled) {
    return useQuery({
        ...readOptions,
        enabled: !!formId && enabled,
        refetchOnWindowFocus: "always",
        refetchOnReconnect: "always",
        queryKey: [...formResultsKey(session, formId), "latest"],
        queryFn: async ({ signal }) => {
            const page = await listFormResults(formId, { limit: 1, signal: accountSignal(signal, session) })
            return readResultPage(page, formId).items[0] ?? null
        },
    })
}

export function useFormResultsReset(formId, session) {
    const queryClient = useQueryClient()
    const busy = useRef(false)
    const isResetting = useCallback(() => busy.current, [])
    const { mutateAsync, isPending } = useMutation({
        retry: false,
        networkMode: "always",
        gcTime: 0,
        mutationFn: async revision => {
            if (session.signal.aborted) return null
            let outcome
            try {
                await resetFormResults(formId, revision, { signal: accountSignal(AbortSignal.timeout(15_000), session) })
                outcome = "reset"
            } catch (error) {
                if (error instanceof Response && error.status === 409) outcome = "conflict"
                else if (error instanceof Response && [400, 401, 403, 404, 422, 429].includes(error.status)) outcome = "rejected"
                else outcome = "uncertain"
            }
            if (session.signal.aborted) return null
            // GET can show a newer revision even when cleanup failed. Only a 204 confirms this reset.
            await refreshFormResults(queryClient, session, formId)
            return session.signal.aborted ? null : outcome
        },
    })

    async function reset(revision) {
        if (session.signal.aborted || busy.current) return null
        busy.current = true
        try {
            return await mutateAsync(revision)
        } finally {
            busy.current = false
        }
    }
    return { reset, working: isPending, isResetting }
}
