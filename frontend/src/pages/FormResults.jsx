import { useTranslation } from "react-i18next"
import { useState } from "react"
import { Link, useLocation, useParams } from "react-router-dom"
import { FormHistoryStatus } from "@/components/forms/FormHistoryStatus"
import { FormResultReview } from "@/components/forms/FormResultReview"
import { FormResultStatistics } from "@/components/forms/FormResultStatistics"
import { BackButton } from "@/components/buttons/BackButton"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useUser } from "@/context/AuthContext"
import { useFormResult, useFormResultHistory } from "@/hooks/useFormResults"
import { formatResultDate, formatResultScore } from "@/lib/formResults"
import { formatTestTime } from "@/lib/formTest"
import { withBackLocation } from "@/lib/backNavigation"

const DISPLAY_PAGE_SIZE = 30

function HistoryTable({ results, path, returnState }) {
    const { t } = useTranslation()
    return (
        <Table aria-label={t("forms:attemptHistory")} data-tour="form-results">
            <TableHeader>
                <TableRow><TableHead>{t("forms:completed")}</TableHead><TableHead>{t("forms:score")}</TableHead><TableHead>{t("forms:time")}</TableHead><TableHead>{t("forms:review")}</TableHead></TableRow>
            </TableHeader>
            <TableBody>
                {results.map(result => (
                    <TableRow key={result.id}>
                        <TableCell><time dateTime={result.created_at}>{formatResultDate(result.created_at)}</time></TableCell>
                        <TableCell>{formatResultScore(result.score)}</TableCell>
                        <TableCell>{result.finish_time === null ? t("forms:unavailable") : formatTestTime(result.finish_time)}</TableCell>
                        <TableCell>
                            <Link to={`${path}/${result.id}`} state={returnState} className="text-primary hover:underline"
                                aria-label={t("forms:reviewAttemptLabel", { date: formatResultDate(result.created_at), score: formatResultScore(result.score) })}>
                                {t("forms:reviewAttempt")}
                            </Link>
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    )
}

function History({ id, session, path, returnState }) {
    const { t } = useTranslation()
    const history = useFormResultHistory(id, session)
    const [visibleCount, setVisibleCount] = useState(DISPLAY_PAGE_SIZE)
    const hasRows = history.items.length > 0

    function reloadHistory() {
        setVisibleCount(DISPLAY_PAGE_SIZE)
        history.reload()
    }

    return (
        <>
            <h2 className="text-lg font-semibold">{t("forms:attemptHistory")}</h2>
            <FormHistoryStatus history={history} onReload={reloadHistory} />
            {history.complete && !hasRows && <p className="rounded-md border bg-card p-4 text-sm">{t("forms:noAttempts")}</p>}
            {history.statistics && <FormResultStatistics statistics={history.statistics} />}
            {hasRows && <>
                <HistoryTable results={history.items.slice(0, visibleCount)} path={path} returnState={returnState} />
                {history.items.length > visibleCount && <Button type="button" variant="outline"
                    onClick={() => setVisibleCount(count => count + DISPLAY_PAGE_SIZE)}>{t("forms:showOlder")}</Button>}
            </>}
        </>
    )
}

function Attempt({ id, responseId, session, returnState }) {
    const { t } = useTranslation()
    const result = useFormResult(id, responseId, session)
    if (result.error instanceof Response && [404, 422].includes(result.error.status)) {
        return <p role="alert">{t("forms:resultUnavailable")}</p>
    }
    if (result.data) return <FormResultReview result={result.data} heading={t("forms:attemptResult")}
        retry={<Button nativeButton={false} render={<Link to={`/forms/${encodeURIComponent(id)}/test`} state={returnState} />}>{t("forms:retry")}</Button>} />
    if (result.isError) return <div className="space-y-2">
        <p role="alert">{t("forms:loadResultFailed")}</p>
        <Button type="button" variant="outline" onClick={() => result.refetch()}>{t("forms:retryResult")}</Button>
    </div>
    return <p role="status">{t("forms:loadingResult")}</p>
}

export function FormResults() {
    const { t } = useTranslation()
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
                    {!responseId && <h1 className="break-words text-xl font-semibold">{title ?? t("forms:formResults")}</h1>}
                </header>
                {responseId ? <Attempt key={`${scope}:${responseId}`} id={id} responseId={responseId.toLowerCase()} session={session} returnState={returnState} />
                    : <History key={scope} id={id} session={session} path={path} returnState={returnState} />}
            </div>
        </section>
    )
}
