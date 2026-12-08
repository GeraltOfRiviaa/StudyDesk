import { formatResultScore } from "@/lib/formResults"
import { formatTestTime } from "@/lib/formTest"

export function FormView({ form, history }) {
    const { statistics, complete } = history
    return (
        <>
            {form.description?.trim() && <p className="whitespace-pre-wrap wrap-anywhere">{form.description}</p>}
            {complete && !statistics && <p className="text-sm text-muted-foreground">Not taken yet</p>}
            <dl className="grid grid-cols-2 gap-3 text-sm">
                {statistics && <>
                    <div><dt className="text-muted-foreground">Average score</dt><dd>{formatResultScore(statistics.average)}</dd></div>
                    <div><dt className="text-muted-foreground">Latest completed score</dt><dd>{formatResultScore(statistics.progression.at(-1).score)}</dd></div>
                </>}
                <div><dt className="text-muted-foreground">Question count</dt><dd>{form.questions?.length ?? 0}</dd></div>
                {form.time_to_finish != null && (
                    <div><dt className="text-muted-foreground">Time limit</dt><dd>{formatTestTime(form.time_to_finish)}</dd></div>
                )}
            </dl>
        </>
    )
}
