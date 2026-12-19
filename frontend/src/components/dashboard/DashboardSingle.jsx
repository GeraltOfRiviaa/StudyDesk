import { formatDate } from "@/i18n/regional"
import { useTranslation } from "react-i18next"
import { lazy, Suspense, useCallback, useId, useState } from "react"
import { RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useItemModal } from "@/context/ItemsModalContext"
import { useDashboardSingle } from "@/hooks/useDashboardSingle"
import { fileFormat, formatFileSize } from "@/lib/fileSelection"
import { formatResultScore } from "@/lib/formResults"
import { ITEM_TYPES } from "@/lib/itemTypes"
import { getContrastColor } from "@/utils/colors"
const MarkdownViewer = lazy(() => import("@/components/notes/MarkdownViewer"))

const graphemes = new Intl.Segmenter()

function SingleSummary({ type, detail, summary, occurrenceExpired, id }) {
    const { t } = useTranslation()
    let content
    if (type === "note" && typeof detail.description === "string") {
        // The shortcut remains a single button, so its summary uses inline formatting only.
        content = <Suspense fallback={null}><MarkdownViewer content={detail.description.trim()} inline /></Suspense>
    }
    if (type === "file") content = `${fileFormat(detail.mime_type)} · ${formatFileSize(detail.size)}`
    if (type === "form") {
        content = summary.isError ? t("dashboard:loadResultFailed") :
            summary.data === undefined ? t("dashboard:checkingResults") : summary.data === null ? t("dashboard:notTaken") :
                t("dashboard:latestResult", { score: formatResultScore(summary.data.score) })
    }
    if (type === "event") {
        const next = summary.data
        if (summary.isError) content = t("dashboard:loadOccurrenceFailed")
        else if (next === null) content = t("dashboard:noUpcomingOccurrence")
        else if (!next || occurrenceExpired) content = t("dashboard:checkingOccurrence")
        else {
            const options = { timeZone: next.timezone, dateStyle: "medium", timeStyle: "short" }
            const date = formatDate(next.start_time, options)
            content = <time dateTime={next.start_time} title={next.timezone}>{date}</time>
        }
    }
    return <span id={id} className="block min-w-0 truncate text-xs">{content}</span>
}

export function DashboardSingle({ item, compact, actions, editing, disabled, onSettings }) {
    const { t } = useTranslation()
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
    const { Icon } = ITEM_TYPES[type]
    const { openItem } = useItemModal()
    const { detail, summary, occurrenceExpired, missing, color } = useDashboardSingle(item, expanded)
    const descriptionId = useId()
    const selected = id && !missing
    const data = selected && !detail.isError ? detail.data : null
    const backgroundColor = data && /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : undefined
    const textColor = backgroundColor && getContrastColor(backgroundColor)
    // Tint away from the text color so the tag's foreground stays readable on hover.
    const style = backgroundColor ? {
        backgroundColor,
        color: textColor,
        "--single-hover-background": `color-mix(in srgb, ${backgroundColor} 92%, ${textColor === "#000000" ? "white" : "black"})`,
        "--single-hover-foreground": textColor,
    } : undefined
    const loading = selected && !detail.isError && !data
    const summaryError = expanded && data && summary?.isError

    return (
        <article ref={measure} data-single-view={expanded ? "expanded" : "compact"}
            data-single-state={data ? "ready" : loading ? "loading" : selected ? "error" : "empty"}
            aria-label={title} style={style}
            className="@container/single-tile relative h-full overflow-hidden rounded-xl border bg-card text-card-foreground">
            <header data-single-actions className="absolute top-1 right-1 z-10">{actions}</header>
            {data ? (
                <button type="button" data-single-open aria-label={t("dashboard:openNamed", { type: t(`shared:object_${item.type}`), title: data.title })}
                    aria-describedby={expanded ? descriptionId : undefined} disabled={disabled}
                    className={`flex size-full min-w-0 cursor-pointer flex-col justify-center gap-1 px-3 py-2 text-left
                        focus-visible:outline-2 focus-visible:outline-offset-[-3px] motion-safe:transition-[background-color,box-shadow]
                        ${expanded ? "" : "items-center pt-3"}`}
                    onClick={() => openItem(type, id)}>
                    {expanded ? (
                        <>
                            <span title={data.title} className={`block w-full truncate font-semibold ${editing ? "pr-24" : "pr-8"}`}>
                                {data.title}
                            </span>
                            <span className={summaryError ? (editing ? "pr-14" : "pr-7") : undefined}>
                                <SingleSummary type={type} detail={data} summary={summary}
                                    occurrenceExpired={occurrenceExpired} id={descriptionId} />
                            </span>
                        </>
                    ) : (
                        <>
                            <span aria-hidden="true" className="text-3xl font-semibold leading-none">
                                {[...graphemes.segment(data.title.trim())][0]?.segment.toLocaleUpperCase() ?? "?"}
                            </span>
                            <span className="absolute bottom-1 left-1 rounded-full bg-card p-1.5 text-card-foreground">
                                <Icon aria-hidden="true" className="size-4" />
                            </span>
                        </>
                    )}
                </button>
            ) : (
                <div className="flex size-full min-w-0 flex-col items-center justify-end gap-0.5 px-1 pb-1 text-center text-xs">
                    {loading ? (
                        <Spinner aria-label={t("shared:itemLoading", { item: t(`shared:object_${item.type}`) })} className="mb-2" />
                    ) : selected ? (
                        <>
                            <span role="alert">{t("dashboard:loadItemFailed")}</span>
                            <Button type="button" size="xs" variant="outline" disabled={detail.isFetching}
                                onClick={() => detail.refetch({ cancelRefetch: false })}>{t("shared:retry")}</Button>
                        </>
                    ) : (
                        <>
                            <span className="max-w-full truncate text-muted-foreground" title={title}>
                                {missing ? t("dashboard:itemUnavailable") : title}
                            </span>
                            <Button type="button" size="xs" variant="ghost" disabled={disabled} data-tour="single-settings"
                                aria-label={t("dashboard:selectFor", { title })} onClick={onSettings}>{t("dashboard:selectItem")}</Button>
                        </>
                    )}
                </div>
            )}
            {summaryError && (
                <Button type="button" size="icon-xs" variant="overlay" data-single-summary-retry className="absolute right-1 bottom-1"
                    aria-label={t("dashboard:retrySummary")} disabled={summary.isFetching}
                    onClick={() => summary.refetch({ cancelRefetch: false })}>
                    <RotateCw aria-hidden="true" />
                </Button>
            )}
        </article>
    )
}
