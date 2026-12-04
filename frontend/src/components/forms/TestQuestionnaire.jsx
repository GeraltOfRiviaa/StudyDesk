import { useMemo, useState } from "react"
import { Questionnaire } from "@shadcn/react/questionnaire"
import { Button } from "@/components/ui/button"

export function TestQuestionnaire({ questions, selections, select, onSubmit }) {
    const [active, setActive] = useState(String(questions[0].id))
    const items = useMemo(() => questions.map(question => ({ name: String(question.id), required: false })), [questions])
    const current = questions.find(question => String(question.id) === active)
    const currentSelection = selections[current.id] ?? []
    const last = current === questions.at(-1)

    return (
        <Questionnaire.Root items={items} item={active} onItemChange={setActive} onSubmit={event => {
            event.preventDefault()
            onSubmit()
        }} className="space-y-4 rounded-md border bg-card p-4 sm:p-6">
            <Questionnaire.Progress aria-label="Question progress" className="text-sm font-medium text-muted-foreground" />
            {questions.map(question => {
                const multiple = question.input_type === "multiple_choice"
                const selected = selections[question.id] ?? []
                return (
                    <Questionnaire.Item key={question.id} name={String(question.id)} multiple={multiple}
                        className="min-w-0 space-y-3">
                        <Questionnaire.Title className="break-words text-lg font-semibold">{question.title}</Questionnaire.Title>
                        <Questionnaire.Description className="text-sm text-muted-foreground">
                            {multiple ? "Select all that apply." : "Select one answer."}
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
            })}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="ghost" disabled={!currentSelection.length} onClick={() => select(current.id, null)}>
                    Clear answer
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                    <Questionnaire.Previous render={<Button variant="outline" />}>Previous</Questionnaire.Previous>
                    {/* Questionnaire uses Skip to advance an optional unanswered item. */}
                    {!last && (currentSelection.length
                        ? <Questionnaire.Next render={<Button variant="outline" />}>Next</Questionnaire.Next>
                        : <Questionnaire.Skip render={<Button variant="outline" />}>Next</Questionnaire.Skip>)}
                    <Button type="button" onClick={onSubmit}>Submit</Button>
                </div>
            </div>
        </Questionnaire.Root>
    )
}
