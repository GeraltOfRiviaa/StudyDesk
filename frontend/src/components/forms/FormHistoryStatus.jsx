import { Button } from "@/components/ui/button"

export function FormHistoryStatus({ history, onReload = history.reload, disabled, showLoading = true }) {
    if (history.badCursor) return (
        <div className="space-y-2">
            <p role="alert">Result history changed or could not continue. Reload it to see the current statistics.</p>
            <Button type="button" variant="outline" disabled={disabled} onClick={onReload}>Reload history</Button>
        </div>
    )
    if (history.error) {
        const unavailable = history.error instanceof Response && history.error.status === 404
        return (
            <div className="space-y-2">
                <p role="alert">{unavailable ? "This form is unavailable."
                    : history.items.length ? "Could not load the rest of the history." : "Could not load attempt history."}</p>
                {!unavailable && <Button type="button" variant="outline" disabled={disabled} onClick={history.retry}>Retry history</Button>}
            </div>
        )
    }
    if (showLoading && !history.complete) return (
        <p role="status" className="text-sm text-muted-foreground">
            {history.fetchStatus === "paused" ? "Waiting for a connection…"
                : history.items.length ? "Loading all attempts for statistics…" : "Loading attempt history…"}
        </p>
    )
    return null
}
