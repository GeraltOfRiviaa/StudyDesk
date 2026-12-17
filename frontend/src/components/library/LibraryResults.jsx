import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TagRow } from "@/components/tags/TagRows"
import { useLibraryInfiniteScroll } from "@/hooks/useLibraryInfiniteScroll"
import { FormRow } from "@/components/forms/FormRow"
import { LibraryRow } from "./LibraryRow"

function LoadingRows({ itemsMode, count, label, compact }) {
    const columns = compact ? "dashboard-table-columns" : itemsMode
        ? "grid-cols-[minmax(0,1fr)_7rem] md:grid-cols-[minmax(0,1fr)_11rem_7rem] lg:grid-cols-[minmax(0,1fr)_14rem_8rem_8rem]"
        : "grid-cols-[minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_7rem] md:grid-cols-[minmax(0,1fr)_8rem_8rem]"

    return (
        // Keep the absolute screen-reader label inside the scroll area to avoid a document scrollbar.
        <div role="status" className="relative">
            <span className="sr-only">{label}</span>
            {Array.from({ length: count }, (_, index) => (
                <div
                    key={index}
                    aria-hidden="true"
                    className={`grid min-h-9 items-center gap-2 border-b px-2 ${columns}`}
                >
                    <div className="flex min-w-0 items-center gap-2">
                        <Skeleton className="size-4 shrink-0" />
                        {!itemsMode && <Skeleton className="size-3 shrink-0 rounded-full" />}
                        <Skeleton className="h-4 w-3/4 max-w-40" />
                    </div>
                    {itemsMode && <Skeleton className="h-4 w-16 rounded-full" />}
                    {!compact && <Skeleton className={`hidden h-4 w-16 ${itemsMode ? "md:block" : "sm:block"}`} />}
                    {!compact && <Skeleton className={`hidden h-4 w-16 ${itemsMode ? "lg:block" : "md:block"}`} />}
                </div>
            ))}
        </div>
    )
}

function ResultsError({ message, onRetry, retrying, action }) {
    const { t } = useTranslation()
    return (
        <div className="flex flex-col items-center gap-2 px-3 py-4 text-center">
            <p role="status" className="text-sm">{message}</p>
            <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
                {action ?? t("shared:retry")}
            </Button>
        </div>
    )
}

export function LibraryResults({
    itemsMode, query, rows, itemTags, selected, onToggle,
    initialLoading, initialError, initialRetrying, onInitialRetry, onReload, restricted, onReset,
    compact = false, catalogCards, onScroll,
}) {
    const { t } = useTranslation()
    const catalog = catalogCards !== undefined
    const kind = itemsMode ? "Items" : "Tags"
    const busy = query.fetchStatus !== "idle"
    const { scrollRef, sentinelRef, wasRequested } = useLibraryInfiniteScroll({
        enabled: !initialLoading && !initialError && !busy && query.isSuccess,
        cursor: query.nextCursor,
        fetchNextPage: query.fetchNextPage,
    })
    const retryPage = !!query.nextCursor && (query.isFetchNextPageError || wasRequested)
    const empty = !rows.length && query.isSuccess && !query.nextCursor && !query.hasInvalidCursor
    const refresh = () => query.refetch({ cancelRefetch: false })

    return (
        <div ref={scrollRef} onScroll={onScroll} data-table-rows={compact || undefined}
            data-catalog-scroll={catalog || undefined} data-listing-scroll={compact || catalog || undefined}
            role={itemsMode && !catalog ? "rowgroup" : undefined}
            className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
            {initialLoading ? (
                catalog ? <CatalogLoading /> : <LoadingRows itemsMode={itemsMode} compact={compact}
                    count={compact ? 2 : 6} label={t(`library:loading${kind}`)} />
            ) : initialError ? (
                <ResultsError message={catalog ? t("library:loadCatalogFailed") :
                    compact ? t("library:loadTableFailed") : t(`library:loadFailed${kind}`)}
                    onRetry={onInitialRetry} retrying={initialRetrying} />
            ) : empty ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-2 p-4 text-center">
                    <p className="font-medium">{restricted
                        ? t(`library:noMatches${kind}`)
                        : catalog ? t("library:emptyCatalog") : compact ? t("library:emptyTable") :
                            itemsMode ? t("library:emptyLibrary") : t("library:emptyTags")}</p>
                    {restricted ? (
                        <Button type="button" size="sm" variant="outline" onClick={onReset}>{t("library:resetFilters")}</Button>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            {compact || catalog ? t("library:addItemHint") :
                                t(itemsMode ? "library:firstNote" : "library:firstTag")}
                        </p>
                    )}
                </div>
            ) : (
                <>
                    {catalog ? catalogCards : itemsMode ? rows.map(item => {
                        const Row = item.type === "form" ? FormRow : LibraryRow
                        return <Row key={`${item.type}:${item.id}`} item={item} tags={itemTags} selected={selected}
                            onToggle={onToggle} compact={compact} />
                    }) : rows.map(tag => (
                        <TagRow key={tag.id} tag={tag} selected={selected} onToggle={onToggle} />
                    ))}

                    {query.isFetchingNextPage ? (
                        catalog ? <CatalogLoading more /> :
                            <LoadingRows itemsMode={itemsMode} compact={compact} count={2} label={t(`library:loadingMore${kind}`)} />
                    ) : query.hasInvalidCursor ? (
                        <ResultsError message={t(`library:continueFailed${kind}`)} onRetry={onReload} retrying={busy} action={t("library:reloadResults")} />
                    ) : query.isRefetchError ? (
                        <ResultsError message={catalog ? t("library:refreshCatalogFailed") : t(`library:refreshFailed${kind}`)}
                            onRetry={refresh} retrying={busy} />
                    ) : retryPage ? (
                        <ResultsError
                            message={query.isFetchNextPageError ? t(`library:loadMoreFailed${kind}`) : t(`library:moreAvailable${kind}`)}
                            onRetry={query.fetchNextPage}
                            retrying={busy}
                        />
                    ) : query.isSuccess && rows.length > 0 && !query.nextCursor ? (
                        <p className="px-3 py-3 text-center text-xs text-muted-foreground">{t(`library:allLoaded${kind}`)}</p>
                    ) : null}

                    {query.nextCursor && !retryPage && <div ref={sentinelRef} aria-hidden="true" className="h-px" />}
                </>
            )}
        </div>
    )
}

function CatalogLoading({ more = false }) {
    const { t } = useTranslation()
    return (
        <div role="status" className="dashboard-catalog-cards relative grid gap-2 p-2">
            <span className="sr-only">{more ? t("library:loadingMoreItems") : t("library:loadingCatalog")}</span>
            {[0, 1, 2].map(key => <Skeleton aria-hidden="true" key={key} className="h-16 rounded-lg" />)}
        </div>
    )
}
