import { useTranslation } from "react-i18next"
import { useId, useLayoutEffect, useRef, useState } from "react"
import { Check, Minus, X } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { formatTestTime } from "@/lib/formTest"
import { countResultQuestions, formatResultScore, scoreFeedback } from "@/lib/formResults"



function ResultSummary({ result, heading, titleId }) {
    const { t } = useTranslation()
    const points = result.earned_points === null && result.max_points === null
        ? t("forms:unavailable") : `${result.earned_points ?? t("forms:unavailable")} / ${result.max_points ?? t("forms:unavailable")}`
    const feedback = scoreFeedback(result.score)
    const counts = result.questions && countResultQuestions(result.questions)
    const score = formatResultScore(result.score)
    const tiles = counts && [
        { value: counts.mistakes, label: t("forms:mistakeCount", { count: counts.mistakes }), icon: X },
        { value: counts.correct, label: t("forms:correct"), icon: Check },
        ...(counts.unanswered ? [{ value: counts.unanswered, label: t("forms:unanswered"), icon: Minus }] : []),
    ]

    return (
        <div className="space-y-7 sm:space-y-9">
            <h2 id={titleId} className="sr-only">{heading}</h2>
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 font-medium">
                    <span>{t("forms:successRate")}</span><span className="tabular-nums">{score}</span>
                </div>
                <div role="progressbar" aria-label={t("forms:successRate")} aria-valuemin={0} aria-valuemax={100}
                    aria-valuenow={result.score} aria-valuetext={score} className="h-1 overflow-hidden rounded-full bg-muted">
                    <div className="h-full bg-primary" style={{ width: `${result.score}%` }} />
                </div>
            </div>
            <div className="space-y-1.5 px-3 text-center">
                <p className="text-2xl font-semibold">{t(feedback.title)}</p>
                <p className="mx-auto max-w-lg text-sm text-muted-foreground sm:text-base">{t(feedback.text)}</p>
            </div>
            {tiles ? <div className="flex flex-wrap justify-center gap-3 sm:gap-5">
                {tiles.map(({ value, label, icon: Icon }) => (
                    <div key={label} className="grid min-w-23 justify-items-center gap-2 rounded-md border bg-card px-3 py-3 sm:min-w-28 sm:px-4">
                        <Icon className="size-5" aria-hidden="true" />
                        <span className="text-sm font-medium">{value} {label}</span>
                    </div>
                ))}
            </div> : <p className="text-center text-sm text-muted-foreground">{t("forms:questionDetailsUnavailable")}</p>}
            <dl className="flex flex-wrap justify-center gap-x-6 gap-y-2 text-center text-sm">
                <div><dt className="text-muted-foreground">{t("forms:points")}</dt><dd className="font-medium">{points}</dd></div>
                <div><dt className="text-muted-foreground">{t("forms:completionTime")}</dt>
                    <dd className="font-medium">{result.finish_time === null ? t("forms:unavailable") : formatTestTime(result.finish_time)}</dd></div>
            </dl>
        </div>
    )
}

function ResultDetails({ questions, titleId }) {
    const { t } = useTranslation()
    return (
        <div className="space-y-4">
            <h2 id={titleId} className="sr-only">{t("forms:questionReview")}</h2>
            {!questions && <p className="rounded-md border bg-card p-4 text-sm">{t("forms:questionDetailsUnavailable")}</p>}
            <ol className="space-y-6">
                {questions?.map((question, index) => {
                    const multiple = question.input_type === "multiple_choice"
                    return (
                        <li key={question.id} className="space-y-3">
                            <div className="space-y-1">
                                <div className="flex flex-wrap justify-between gap-x-2 text-sm text-muted-foreground">
                                    <span>{t("forms:questionOf", { position: index + 1, total: questions.length })}</span>
                                    <span>{question.earned_points} / {question.max_points} points</span>
                                </div>
                                <h3 className="break-words text-lg font-semibold">{question.title}</h3>
                                <p className="text-sm text-muted-foreground">{multiple ? t("forms:pickMultiple") : t("forms:pickOne")}</p>
                                {!question.selected_option_ids.length && <p className="text-sm font-medium">{t("forms:unanswered")}</p>}
                            </div>
                            <ul className="space-y-3">
                                {question.options.map(option => {
                                    const selected = question.selected_option_ids.includes(option.id)
                                    const correct = question.correct_options.includes(option.id)
                                    const incorrect = selected && !correct
                                    const missing = correct && !selected
                                    const matched = correct && selected
                                    const tone = matched ? "border-chart-3/60 bg-chart-3/10"
                                        : missing ? "border-yellow-500/50 bg-yellow-500/15"
                                            : incorrect ? "border-destructive/50 bg-destructive/15" : ""
                                    const marker = matched ? "border-chart-3 text-chart-3"
                                        : missing ? "border-yellow-700 text-yellow-700 dark:border-yellow-400 dark:text-yellow-400"
                                            : incorrect ? "border-destructive text-destructive" : "border-muted-foreground/60"
                                    return (
                                        <li key={option.id} className={`flex items-start gap-3 rounded-md border p-3 sm:p-4 ${tone}`}>
                                            <span aria-hidden="true" className={`mt-0.5 grid size-4 shrink-0 place-items-center border ${marker} ${multiple ? "rounded-sm" : "rounded-full"}`}>
                                                {matched && <Check className="size-3" />}
                                                {incorrect && <X className="size-3" />}
                                                {missing && <span className="text-xs leading-none font-bold">!</span>}
                                            </span>
                                            <div className="min-w-0 space-y-0.5 text-sm">
                                                <p className="break-words font-medium">{option.answer}</p>
                                                {option.description && <p className="break-words whitespace-pre-wrap text-muted-foreground">{option.description}</p>}
                                                {(selected || correct) && <div className="flex flex-wrap gap-x-2 text-xs font-medium text-muted-foreground">
                                                    {selected && <span className="sr-only">{t("forms:selected")}</span>}
                                                    {correct && <span className="sr-only">{t("forms:correctAnswer")}</span>}
                                                    {incorrect && <span className="sr-only">{t("forms:incorrectAnswer")}</span>}
                                                    {missing && <span>{t("forms:missingAnswer")}</span>}
                                                </div>}
                                            </div>
                                        </li>
                                    )
                                })}
                            </ul>
                        </li>
                    )
                })}
            </ol>
        </div>
    )
}

export function FormResultReview({ result, heading, retry }) {
    const { t } = useTranslation()
    const [details, setDetails] = useState(false)
    const panel = useRef(null)
    const movingFocus = useRef(false)
    const titleId = useId()

    useLayoutEffect(() => {
        if (!movingFocus.current) return
        movingFocus.current = false
        // Move keyboard focus without scrolling the document and clipping the app navigation.
        panel.current?.focus({ preventScroll: true })
        panel.current?.closest("[data-form-scroll]")?.scrollTo({ top: 0 })
    }, [details])

    function switchView() {
        movingFocus.current = true
        setDetails(value => !value)
    }

    return (
        <section ref={panel} tabIndex={-1} aria-labelledby={titleId}
            className="space-y-5 focus:outline-none sm:space-y-7">
            {details ? <ResultDetails questions={result.questions} titleId={titleId} />
                : <ResultSummary result={result} heading={heading} titleId={titleId} />}
            <div className="flex flex-wrap justify-center gap-2 sm:gap-4">
                <Button type="button" variant="secondary" onClick={switchView}>{details ? t("forms:summary") : t("forms:detail")}</Button>
                <Button variant="secondary" nativeButton={false} render={<Link to="/" />}>{t("forms:dashboard")}</Button>
                {retry}
            </div>
        </section>
    )
}
