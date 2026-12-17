import { useTranslation } from "react-i18next"
import { lazy, Suspense } from "react"
import { formatResultScore } from "@/lib/formResults"

const ScoreProgression = lazy(() => import("@/components/forms/ScoreProgression"))

export function FormResultStatistics({ statistics }) {
    const { t } = useTranslation()
    return (
        <section className="space-y-4 rounded-md border bg-card p-4 sm:p-6">
            <h2 className="text-lg font-semibold">{t("forms:statistics")}</h2>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div><dt className="text-muted-foreground">{t("forms:attemptCount")}</dt><dd className="font-medium">{statistics.count}</dd></div>
                <div><dt className="text-muted-foreground">{t("forms:averageScore")}</dt><dd className="font-medium">{formatResultScore(statistics.average)}</dd></div>
                <div><dt className="text-muted-foreground">{t("forms:bestScore")}</dt><dd className="font-medium">{formatResultScore(statistics.best)}</dd></div>
            </dl>
            <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">{t("forms:loadingProgression")}</p>}>
                <ScoreProgression attempts={statistics.progression} />
            </Suspense>
        </section>
    )
}
