import { lazy, Suspense } from "react"
import { formatResultScore } from "@/lib/formResults"

const ScoreProgression = lazy(() => import("@/components/forms/ScoreProgression"))

export function FormResultStatistics({ statistics }) {
    return (
        <section className="space-y-4 rounded-md border bg-card p-4 sm:p-6">
            <h2 className="text-lg font-semibold">Statistics</h2>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div><dt className="text-muted-foreground">Attempt count</dt><dd className="font-medium">{statistics.count}</dd></div>
                <div><dt className="text-muted-foreground">Average score</dt><dd className="font-medium">{formatResultScore(statistics.average)}</dd></div>
                <div><dt className="text-muted-foreground">Best score</dt><dd className="font-medium">{formatResultScore(statistics.best)}</dd></div>
            </dl>
            <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading score progression…</p>}>
                <ScoreProgression attempts={statistics.progression} />
            </Suspense>
        </section>
    )
}
