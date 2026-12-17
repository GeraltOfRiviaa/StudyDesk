import { useTranslation } from "react-i18next"
import { useMemo, useState } from "react"
import { Questionnaire } from "@shadcn/react/questionnaire"
import { Button } from "@/components/ui/button"

function TestProgress() {
    const { t } = useTranslation()
    return <Questionnaire.Progress aria-label={t("forms:questionProgress")} render={(props, { current, total }) => {
        const segments = Math.min(total, 8)
        const position = total ? (current / total) * segments : 0
        return (
            <div {...props} className="space-y-4">
                <div aria-hidden="true" className="flex gap-1.5 sm:gap-2">
                    {Array.from({ length: segments }, (_, index) => {
                        // Partial segments retain the exact progress when a form has more than eight questions.
                        const fraction = Math.min(1, Math.max(0, position - index))
                        return <span key={index} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                            <span className="block h-full rounded-full bg-primary" style={{ width: `${fraction * 100}%` }} />
                        </span>
                    })}
                </div>
                <p className="text-sm font-medium text-muted-foreground">{t("forms:questionOf", { position: current, total })}</p>
            </div>
        )
    }} />
}

export function TestQuestionnaire({ questions, selections, select, onSubmit }) {
    const { t } = useTranslation()
    const [active, setActive] = useState(String(questions[0].id))
    const items = useMemo(() => questions.map(question => ({ name: String(question.id), required: false })), [questions])
    const current = questions.find(question => String(question.id) === active)
    const hasAnswer = Boolean(selections[current.id]?.length)
    const first = current === questions[0]
    const last = current === questions.at(-1)

    return (
        <Questionnaire.Root items={items} item={active} onItemChange={setActive} onSubmit={event => {
            event.preventDefault()
            onSubmit()
        }} className="space-y-3">
            <TestProgress />
            <div className="space-y-4 rounded-md border bg-card p-4 sm:p-6">
                {questions.map(question => (
                    <TestQuestion key={question.id} question={question} selected={selections[question.id] ?? []} select={select} />
                ))}
                <div className="grid grid-cols-2 items-center gap-2">
                    {first ? <Button type="button" variant="outline" className="justify-self-start" disabled>{t("forms:previous")}</Button>
                        : <Questionnaire.Previous render={<Button variant="outline" className="justify-self-start" />}>{t("forms:previous")}</Questionnaire.Previous>}
                    {/* Questionnaire uses Skip to advance an optional unanswered item. */}
                    {last ? <Button type="button" className="col-start-2 justify-self-end" disabled={!hasAnswer} onClick={onSubmit}>
                        {hasAnswer ? t("forms:submit") : t("forms:next")}
                    </Button>
                        : hasAnswer
                            ? <Questionnaire.Next render={<Button className="col-start-2 justify-self-end" />}>{t("forms:next")}</Questionnaire.Next>
                            : <Questionnaire.Skip render={<Button className="col-start-2 justify-self-end" />}>{t("forms:next")}</Questionnaire.Skip>}
                </div>
            </div>
        </Questionnaire.Root>
    )
}

function TestQuestion({ question, selected, select }) {
    const { t } = useTranslation()
    const multiple = question.input_type === "multiple_choice"
    const titleId = `test-question-${question.id}`
    return (
        <Questionnaire.Item name={String(question.id)} multiple={multiple} aria-labelledby={titleId} className="min-w-0 space-y-3">
            <Questionnaire.Title className="w-full pb-1">
                <span className="flex items-start justify-between gap-2">
                    <span id={titleId} data-slot="test-question-title" className="min-w-0 break-words text-lg font-semibold">
                        {question.title}
                    </span>
                    <Button type="button" variant="outline" size="sm" disabled={!selected.length}
                        onClick={() => select(question.id, null)}>{t("forms:clearAnswer")}</Button>
                </span>
            </Questionnaire.Title>
            <Questionnaire.Description className="text-sm text-muted-foreground">
                {multiple ? t("forms:selectAllPrompt") : t("forms:selectOnePrompt")}
            </Questionnaire.Description>
            <Questionnaire.Choices className="grid gap-2">
                {question.options.map(option => (
                    <Questionnaire.Choice key={option.id} value={String(option.id)} checked={selected.includes(option.id)}
                        onChange={event => select(question.id, option.id, event.target.checked)}
                        className="flex min-w-0 cursor-pointer items-start gap-3 rounded-md border p-3 hover:bg-muted/40 data-checked:border-primary data-checked:bg-primary/10">
                        <Questionnaire.ChoiceInput className="mt-1 size-4 shrink-0 accent-primary" />
                        <Questionnaire.ChoiceLabel className="min-w-0 break-words">
                            <span className="block font-medium">{option.answer}</span>
                            {option.description && <span className="block whitespace-pre-wrap text-sm text-muted-foreground">
                                {option.description}
                            </span>}
                        </Questionnaire.ChoiceLabel>
                    </Questionnaire.Choice>
                ))}
            </Questionnaire.Choices>
        </Questionnaire.Item>
    )
}
