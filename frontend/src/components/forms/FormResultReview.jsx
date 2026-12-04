import { formatTestTime } from "@/lib/formTest"
import { formatResultScore, scoreFeedback } from "@/lib/formResults"

export function FormResultReview({ result, heading }) {
    const points = result.earned_points === null && result.max_points === null
        ? "Unavailable" : `${result.earned_points ?? "Unavailable"} / ${result.max_points ?? "Unavailable"}`

    return (
        <div className="space-y-4">
            <section className="space-y-3 rounded-md border bg-card p-4 sm:p-6">
                <h2 className="text-lg font-semibold">{heading}</h2>
                <dl className="grid gap-3 text-sm sm:grid-cols-3">
                    <div><dt className="text-muted-foreground">Points</dt><dd className="font-medium">{points}</dd></div>
                    <div><dt className="text-muted-foreground">Score</dt><dd className="font-medium">{formatResultScore(result.score)}</dd></div>
                    <div><dt className="text-muted-foreground">Completion time</dt>
                        <dd className="font-medium">{result.finish_time === null ? "Unavailable" : formatTestTime(result.finish_time)}</dd></div>
                </dl>
                <p className="text-sm text-muted-foreground">{scoreFeedback(result.score)}</p>
            </section>
            <section className="space-y-3">
                <h2 className="text-lg font-semibold">Question review</h2>
                {result.questions === null && <p className="rounded-md border bg-card p-4 text-sm">
                    Question details are unavailable for this attempt.
                </p>}
                <ol className="space-y-3">
                    {result.questions?.map(question => (
                        <li key={question.id} className="space-y-3 rounded-md border bg-card p-4">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <h3 className="min-w-0 break-words font-medium">{question.title}</h3>
                                <p className="shrink-0 text-sm text-muted-foreground">{question.earned_points} / {question.max_points} points</p>
                            </div>
                            {!question.selected_option_ids.length && <p className="text-sm font-medium">Unanswered</p>}
                            <ul className="space-y-2">
                                {question.options.map(option => {
                                    const selected = question.selected_option_ids.includes(option.id)
                                    const correct = question.correct_options.includes(option.id)
                                    const tone = correct ? "border-primary/50 bg-primary/10" : selected ? "border-destructive/50 bg-destructive/10" : ""
                                    return (
                                        <li key={option.id} className={`space-y-1 rounded-md border p-3 text-sm ${tone}`}>
                                            <p className="break-words font-medium">{option.answer}</p>
                                            {option.description && <p className="break-words whitespace-pre-wrap text-muted-foreground">{option.description}</p>}
                                            {(selected || correct) && <div className="flex flex-wrap gap-2 text-xs">
                                                {selected && <span className="rounded-full border bg-background px-2 py-0.5">Selected</span>}
                                                {correct && <span className="rounded-full border bg-background px-2 py-0.5">Correct answer</span>}
                                                {selected && !correct && <span className="rounded-full border bg-background px-2 py-0.5">Incorrect answer</span>}
                                            </div>}
                                        </li>
                                    )
                                })}
                            </ul>
                        </li>
                    ))}
                </ol>
            </section>
        </div>
    )
}
