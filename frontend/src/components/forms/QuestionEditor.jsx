import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { changeQuestionType, MAX_OPTIONS, QUESTION_TYPES, reorderTarget } from "@/lib/questionBuilder"

export function ReorderControls({ scope, id, index, count, label, move, disabled }) {
    return (
        <div className="flex items-center gap-0.5">
            <span aria-hidden="true" className="hidden cursor-grab text-muted-foreground sm:inline-flex"
                draggable={!disabled}
                onDragStart={event => {
                    if (disabled) return
                    event.dataTransfer.effectAllowed = "move"
                    event.dataTransfer.setData(`application/x-studydesk-${scope}`, String(id))
                }}>
                <GripVertical className="size-4" />
            </span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${label} up`}
                disabled={disabled || index === 0} onClick={() => move(id, index - 1)}><ArrowUp /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${label} down`}
                disabled={disabled || index === count - 1} onClick={() => move(id, index + 1)}><ArrowDown /></Button>
        </div>
    )
}

export function QuestionEditor({ question, update, addOption, moveOption, disabled, error }) {
    const { id, title, input_type: type, options, correct_options: correct } = question
    const trueFalse = type === "true_false"
    const multiple = type === "multiple_choice"
    const scope = `option-${id}`
    const errorId = `question-${id}-error`
    const fieldError = (field, optionId) => error?.field === field && error?.optionId === optionId
        ? { "aria-invalid": true, "aria-describedby": errorId } : {}

    function updateOption(id, patch) {
        update({ ...question, options: options.map(option => option.id === id ? { ...option, ...patch } : option) })
    }

    function removeOption(id) {
        update({
            ...question,
            options: options.filter(option => option.id !== id),
            correct_options: correct.filter(correctId => correctId !== id),
        })
    }

    function selectCorrect(id, checked) {
        const selected = multiple ? (checked ? [...correct, id] : correct.filter(value => value !== id)) : [id]
        update({ ...question, correct_options: selected })
    }

    return (
        <fieldset disabled={disabled} className="min-w-0 space-y-4 rounded-md border bg-card p-4">
            <legend className="px-1 text-sm font-medium">Edit question</legend>
            {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error.message}</p>}
            <label className="grid gap-1.5 text-sm font-medium">
                Question title
                <Input value={title} onChange={event => update({ ...question, title: event.target.value })} {...fieldError("title")} />
            </label>
            <div className="space-y-1.5">
                <label className="grid gap-1.5 text-sm font-medium">
                    Question type
                    <select className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm sm:w-56"
                        value={type} onChange={event => update(changeQuestionType(question, event.target.value))}
                        aria-describedby={options.length > 2 ? "two-options-required" : undefined} {...fieldError("type")}>
                        {Object.entries(QUESTION_TYPES).map(([value, name]) => (
                            <option key={value} value={value} disabled={value === "true_false" && options.length !== 2}>{name}</option>
                        ))}
                    </select>
                </label>
                {options.length > 2 && <p id="two-options-required" className="text-sm text-muted-foreground">
                    Remove options until two remain to switch to True / false.
                </p>}
            </div>
            <fieldset className="min-w-0 space-y-2" {...fieldError("correct")}>
                <legend className="pb-2 text-sm font-medium">{multiple ? "Select all correct answers" : "Select one correct answer"}</legend>
                {options.map((option, index) => {
                    const number = index + 1
                    return (
                        <div key={option.id} className="space-y-2 rounded-md border p-3"
                            {...reorderTarget(scope, index, moveOption, disabled)}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <label className="flex items-center gap-2 text-sm">
                                    <input type={multiple ? "checkbox" : "radio"} name={`correct-${id}`}
                                        className="size-4 accent-primary" checked={correct.includes(option.id)}
                                        aria-label={`Option ${number} is correct`}
                                        onChange={event => selectCorrect(option.id, event.target.checked)} />
                                    Correct
                                </label>
                                <div className="flex items-center">
                                    <ReorderControls scope={scope} id={option.id} index={index} count={options.length}
                                        label={`option ${number}`} move={moveOption} disabled={disabled} />
                                    {!trueFalse && <Button type="button" variant="ghost" size="icon-sm"
                                        aria-label={`Remove option ${number}`} disabled={options.length <= 2}
                                        onClick={() => removeOption(option.id)}><Trash2 /></Button>}
                                </div>
                            </div>
                            <label className="grid gap-1.5 text-sm">
                                Answer {number}
                                <Input value={option.answer} onChange={event => updateOption(option.id, { answer: event.target.value })}
                                    {...fieldError("answer", option.id)} />
                            </label>
                            <label className="grid gap-1.5 text-sm">
                                Answer {number} description (optional)
                                <Textarea value={option.description ?? ""} rows={2}
                                    onChange={event => updateOption(option.id, { description: event.target.value })}
                                    {...fieldError("description", option.id)} />
                            </label>
                        </div>
                    )
                })}
            </fieldset>
            {!trueFalse && <Button type="button" variant="outline" disabled={options.length >= MAX_OPTIONS} onClick={addOption}>
                Add option
            </Button>}
        </fieldset>
    )
}
