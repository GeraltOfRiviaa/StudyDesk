import { useCallback, useId, useState } from "react"
import { RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useItemModal } from "@/context/ItemsModalContext"
import { useDashboardSingle } from "@/hooks/useDashboardSingle"
import { fileFormat, formatFileSize } from "@/lib/fileSelection"
import { formatResultScore } from "@/lib/formResults"
import { ITEM_TYPES } from "@/lib/itemTypes"
import { getContrastColor } from "@/utils/colors"

const graphemes = new Intl.Segmenter()

function SingleSummary({ type, detail, summary, occurrenceExpired, id }) {
    let content
    if (type === "note") content = typeof detail.description === "string" && detail.description.trim()
    if (type === "file") content = `${fileFormat(detail.mime_type)} · ${formatFileSize(detail.size)}`
    if (type === "form") {
        content = summary.isError ? "Could not load result" :
            summary.data === undefined ? "Checking results…" : summary.data === null ? "Not taken yet" :
                `Latest result ${formatResultScore(summary.data.score)}`
    }
    if (type === "event") {
        const next = summary.data
        if (summary.isError) content = "Could not load next occurrence"
        else if (next === null) content = "No upcoming occurrence"
        else if (!next || occurrenceExpired) content = "Checking next occurrence…"
        else {
            const options = { timeZone: next.timezone, dateStyle: "medium", timeStyle: "short" }
            const date = new Intl.DateTimeFormat(undefined, options).format(new Date(next.start_time))
            content = <time dateTime={next.start_time} title={next.timezone}>{date}</time>
        }
    }
    return <span id={id} className="block min-w-0 truncate text-xs">{content}</span>
}

export function DashboardSingle({ item, compact, titleInput, actions, editing, disabled, onSettings }) {
    const [fitsSummary, setFitsSummary] = useState(false)
    const expanded = !compact && fitsSummary
    const measure = useCallback(node => {
        if (!node) return
        // Grid units vary in physical width between breakpoints and when the page is resized.
        const observer = new ResizeObserver(([entry]) => {
            setFitsSummary(entry.contentRect.width >= 208 && entry.contentRect.height >= 80)
        })
        observer.observe(node)
        return () => observer.disconnect()
    }, [])
    const { type, item_id: id, title } = item
    const { Icon, label } = ITEM_TYPES[type]
    const { openItem } = useItemModal()
    const { detail, summary, occurrenceExpired, missing, color } = useDashboardSingle(item, expanded)
    const descriptionId = useId()
    const selected = id && !missing
    const data = selected && !detail.isError ? detail.data : null
    const backgroundColor = data && /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : undefined
    const style = backgroundColor ? { backgroundColor, color: getContrastColor(backgroundColor) } : undefined
    const loading = selected && !detail.isError && !data
    const summaryError = expanded && data && summary?.isError

    return (
        <article ref={measure} data-single-view={expanded ? "expanded" : "compact"}
            data-single-state={data ? "ready" : loading ? "loading" : selected ? "error" : "empty"}
            aria-label={title} style={style}
            className={`@container/single-tile relative h-full overflow-hidden rounded-xl border bg-card text-card-foreground
                ${editing ? "flex flex-col" : ""}`}>
            <header data-single-actions className={editing
                ? "z-10 flex min-w-0 shrink-0 items-center gap-1 px-1 pt-1"
                : "absolute top-1 right-1 z-10"}>
                {titleInput}
                {actions}
            </header>
            {data ? (
                <button type="button" aria-label={`Open ${label.toLowerCase()} ${data.title}`}
                    aria-describedby={expanded ? descriptionId : undefined} disabled={disabled}
                    className={`flex size-full min-w-0 cursor-pointer flex-col justify-center gap-1 px-3 py-2 text-left
                        hover:underline focus-visible:outline-2 focus-visible:outline-offset-[-3px]
                        ${editing ? "min-h-0 flex-1 py-1" : ""} ${expanded ? "" : editing ? "items-center" : "items-center pt-3"}`}
                    onClick={() => openItem(type, id)}>
                    {expanded ? (
                        <>
                            <span title={data.title} className={`block w-full truncate font-semibold ${editing ? "" : "pr-8"}`}>
                                {data.title}
                            </span>
                            <span className={summaryError ? (editing ? "pr-14" : "pr-7") : undefined}>
                                <SingleSummary type={type} detail={data} summary={summary}
                                    occurrenceExpired={occurrenceExpired} id={descriptionId} />
                            </span>
                        </>
                    ) : (
                        <>
                            <span aria-hidden="true" className={`font-semibold leading-none ${editing ? "text-2xl" : "text-3xl"}`}>
                                {[...graphemes.segment(data.title.trim())][0]?.segment.toLocaleUpperCase() ?? "?"}
                            </span>
                            <span className="absolute bottom-1 left-1 rounded-full bg-card p-1.5 text-card-foreground">
                                <Icon aria-hidden="true" className="size-4" />
                            </span>
                        </>
                    )}
                </button>
            ) : (
                <div className={`flex size-full min-w-0 flex-col items-center justify-end gap-0.5 px-1 pb-1 text-center text-xs
                    ${editing ? "min-h-0 flex-1" : ""}`}>
                    {loading ? (
                        <Spinner aria-label={`Loading ${label.toLowerCase()}`} className="mb-2" />
                    ) : selected ? (
                        <>
                            <span role="alert">Could not load item</span>
                            <Button type="button" size="xs" variant="outline" disabled={detail.isFetching}
                                onClick={() => detail.refetch({ cancelRefetch: false })}>Retry</Button>
                        </>
                    ) : (
                        <>
                            {(!editing || missing) && <span className="max-w-full truncate text-muted-foreground" title={title}>
                                {missing ? "Item unavailable" : title}
                            </span>}
                            <Button type="button" size="xs" variant="ghost" disabled={disabled}
                                aria-label={`Select an item for ${title}`} onClick={onSettings}>Select an item</Button>
                        </>
                    )}
                </div>
            )}
            {summaryError && (
                <Button type="button" size="icon-xs" variant="secondary" data-single-summary-retry className="absolute right-1 bottom-1"
                    aria-label="Retry item summary" disabled={summary.isFetching}
                    onClick={() => summary.refetch({ cancelRefetch: false })}>
                    <RotateCw aria-hidden="true" />
                </Button>
            )}
        </article>
    )
}
