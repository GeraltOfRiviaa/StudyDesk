import { useState } from "react"
import { Link, useLocation, useParams } from "react-router-dom"
import { FormResultReview } from "@/components/forms/FormResultReview"
import { FormResultStatistics } from "@/components/forms/FormResultStatistics"
import { BackButton } from "@/components/ui/BackButton"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useUser } from "@/context/AuthContext"
import { useFormResult, useFormResultHistory, useFormResultsReset } from "@/hooks/useFormResults"
import { formatResultDate, formatResultScore } from "@/lib/formResults"
import { formatTestTime } from "@/lib/formTest"
import { withBackLocation } from "@/lib/backNavigation"

const DISPLAY_PAGE_SIZE = 30

function HistoryTable({ results, path, returnState }) {
    return (
        <Table aria-label="Attempt history">
            <TableHeader>
                <TableRow><TableHead>Completed</TableHead><TableHead>Score</TableHead><TableHead>Time</TableHead><TableHead>Review</TableHead></TableRow>
            </TableHeader>
            <TableBody>
                {results.map(result => (
                    <TableRow key={result.id}>
                        <TableCell><time dateTime={result.created_at}>{formatResultDate(result.created_at)}</time></TableCell>
                        <TableCell>{formatResultScore(result.score)}</TableCell>
                        <TableCell>{result.finish_time === null ? "Unavailable" : formatTestTime(result.finish_time)}</TableCell>
                        <TableCell>
                            <Link to={`${path}/${result.id}`} state={returnState} className="text-primary hover:underline"
                                aria-label={`Review attempt from ${formatResultDate(result.created_at)}, score ${formatResultScore(result.score)}`}>
                                Review attempt
                            </Link>
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    )
}

function History({ id, session, path, returnState }) {
    const { working, reset } = useFormResultsReset(id, session)
    const history = useFormResultHistory(id, session, working)
    const [visibleCount, setVisibleCount] = useState(DISPLAY_PAGE_SIZE)
    const [confirmRevision, setConfirmRevision] = useState(null)
    const [recoveryRevision, setRecoveryRevision] = useState(null)
    const [notice, setNotice] = useState(null)
    const hasRows = history.items.length > 0
    const unavailable = history.error instanceof Response && history.error.status === 404
    const canReset = hasRows && !history.badCursor && Number.isSafeInteger(history.revision) && recoveryRevision === null

    async function resetResults(revision) {
        setConfirmRevision(null)
        setNotice(null)
        const outcome = await reset(revision)
        if (!outcome) return
        setVisibleCount(DISPLAY_PAGE_SIZE)
        setRecoveryRevision(outcome === "uncertain" ? revision : null)
        const messages = {
            reset: "Results reset.",
            conflict: "The result history changed. Review the latest history before confirming another reset.",
            rejected: "Could not reset results. Review the current history before trying again.",
            uncertain: "Could not confirm the reset. Retry the same reset to verify that cleanup finished.",
        }
        setNotice(messages[outcome])
    }

    function reloadHistory() {
        setVisibleCount(DISPLAY_PAGE_SIZE)
        history.reload()
    }

    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">Attempt history</h2>
                {canReset && <Button type="button" variant="destructive" disabled={working}
                    onClick={() => setConfirmRevision(history.revision)}>Reset results</Button>}
            </div>
            {working && <p role="status" className="text-sm">Resetting results…</p>}
            {notice && <p role="status" className="text-sm">{notice}</p>}
            {recoveryRevision !== null && <Button type="button" variant="outline" disabled={working}
                onClick={() => resetResults(recoveryRevision)}>Retry same reset</Button>}
            {history.badCursor ? (
                <div className="space-y-2">
                    <p role="alert">Result history changed or could not continue. Reload it to see the current statistics.</p>
                    <Button type="button" variant="outline" disabled={working} onClick={reloadHistory}>Reload history</Button>
                </div>
            ) : history.error ? (
                <div className="space-y-2">
                    <p role="alert">{unavailable ? "This form is unavailable."
                        : hasRows ? "Could not load the rest of the history." : "Could not load attempt history."}</p>
                    {!unavailable && <Button type="button" variant="outline" disabled={working} onClick={history.retry}>Retry history</Button>}
                </div>
            ) : !history.complete && <p role="status" className="text-sm text-muted-foreground">
                {history.fetchStatus === "paused" ? "Waiting for a connection…"
                    : hasRows ? "Loading all attempts for statistics…" : "Loading attempt history…"}
            </p>}
            {history.complete && !hasRows && <p className="rounded-md border bg-card p-4 text-sm">No completed attempts yet.</p>}
            {history.statistics && !working && <FormResultStatistics statistics={history.statistics} />}
            {hasRows && <>
                <HistoryTable results={history.items.slice(0, visibleCount)} path={path} returnState={returnState} />
                {history.items.length > visibleCount && <Button type="button" variant="outline"
                    onClick={() => setVisibleCount(count => count + DISPLAY_PAGE_SIZE)}>Show older attempts</Button>}
            </>}
            {confirmRevision !== null && <Dialog open onOpenChange={open => { if (!open) setConfirmRevision(null) }}>
                <DialogContent showCloseButton={false}>
                    <DialogHeader>
                        <DialogTitle>Reset results?</DialogTitle>
                        <DialogDescription>This permanently deletes all results for this form and invalidates unfinished attempts.</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => setConfirmRevision(null)}>Cancel</Button>
                        <Button type="button" variant="destructive" onClick={() => resetResults(confirmRevision)}>Reset results</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>}
        </>
    )
}

function Attempt({ id, responseId, session, returnState }) {
    const result = useFormResult(id, responseId, session)
    if (result.error instanceof Response && [404, 422].includes(result.error.status)) {
        return <p role="alert">This result is unavailable. It may have been removed.</p>
    }
    if (result.data) return <FormResultReview result={result.data} heading="Attempt result"
        retry={<Button nativeButton={false} render={<Link to={`/forms/${encodeURIComponent(id)}/test`} state={returnState} />}>Try again</Button>} />
    if (result.isError) return <div className="space-y-2">
        <p role="alert">Could not load this result.</p>
        <Button type="button" variant="outline" onClick={() => result.refetch()}>Retry result</Button>
    </div>
    return <p role="status">Loading result…</p>
}

export function FormResults() {
    const { formId, responseId } = useParams()
    const { session } = useUser()
    const location = useLocation()
    const { state } = location
    const id = formId.toLowerCase()
    const path = `/forms/${encodeURIComponent(id)}/results`
    const title = typeof state?.title === "string" ? state.title : null
    const returnState = withBackLocation(location, { title })
    const scope = `${session.version}:${id}`

    return (
        <section data-form-scroll className="h-full overflow-y-auto [scrollbar-color:var(--border)_transparent]">
            <div className="mx-auto max-w-3xl space-y-4 p-2 sm:p-6">
                <header className="space-y-3">
                    <BackButton fallback={responseId ? path : "/library"} />
                    {!responseId && <h1 className="break-words text-xl font-semibold">{title ?? "Form results"}</h1>}
                </header>
                {responseId ? <Attempt key={`${scope}:${responseId}`} id={id} responseId={responseId.toLowerCase()} session={session} returnState={returnState} />
                    : <History key={scope} id={id} session={session} path={path} returnState={returnState} />}
            </div>
        </section>
    )
}
