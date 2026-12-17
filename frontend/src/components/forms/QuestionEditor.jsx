import { useTranslation } from "react-i18next"
import { memo, useRef, useState } from "react"
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { changeQuestionType, MAX_OPTIONS, QUESTION_TYPES, reorderTarget } from "@/lib/questionBuilder"

function ReorderControls({ scope, id, index, count, label, move, disabled }) {
    const { t } = useTranslation()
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
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t("forms:moveUp", { label })}
                disabled={disabled || index === 0} onClick={() => move(id, index - 1)}><ArrowUp /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t("forms:moveDown", { label })}
                disabled={disabled || index === count - 1} onClick={() => move(id, index + 1)}><ArrowDown /></Button>
        </div>
    )
}

export const QuestionEditor = memo(function QuestionEditor({
    question, position, total, update, addOption, moveOption, moveQuestion, removeQuestion, disabled, error,
}) {
    const { t } = useTranslation()
    const { id, title, input_type: type, options, correct_options: correct } = question
    const trueFalse = type === "true_false"
    const multiple = type === "multiple_choice"
    const scope = `option-${id}`
    const headingId = `question-${id}-heading`
    const errorId = `question-${id}-error`
    const typeHintId = `question-${id}-true-false-hint`
    const [expandedDescriptions, setExpandedDescriptions] = useState(() => new Set())
    const focusDescription = useRef(null)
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

    function openDescription(id) {
        focusDescription.current = id
        setExpandedDescriptions(current => new Set([...current, id]))
    }

    return (
        <fieldset disabled={disabled} aria-labelledby={headingId} className="min-w-0 space-y-4 rounded-md border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id={headingId} className="text-sm font-medium text-muted-foreground">{t("forms:questionOf", { position, total })}</h2>
                <div className="ml-auto flex items-center gap-1">
                    <ReorderControls scope="question" id={id} index={position - 1} count={total}
                        label={t("forms:questionPosition", { position })} move={moveQuestion} disabled={disabled} />
                    <Button type="button" variant="outline" size="icon-sm" disabled={disabled}
                        aria-label={t("forms:removeQuestion", { position })} onClick={() => removeQuestion(id)}><X /></Button>
                </div>
            </div>
            {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error.message}</p>}
            <label className="grid gap-1.5 text-sm font-medium">
                {t("forms:questionTitle")}
                <Input placeholder={t("forms:question")} value={title} onChange={event => update({ ...question, title: event.target.value })} {...fieldError("title")} />
            </label>
            <div className="space-y-1.5">
                <label className="grid gap-1.5 text-sm font-medium">
                    {t("forms:questionType")}
                    <select className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm sm:w-56"
                        value={type} onChange={event => update(changeQuestionType(question, event.target.value))}
                        aria-describedby={options.length > 2 ? typeHintId : undefined} {...fieldError("type")}>
                        {Object.entries(QUESTION_TYPES).map(([value, name]) => (
                            <option key={value} value={value} disabled={value === "true_false" && options.length !== 2}>{t(name)}</option>
                        ))}
                    </select>
                </label>
                {options.length > 2 && <p id={typeHintId} className="text-sm text-muted-foreground">
                    {t("forms:trueFalseLimit")}
                </p>}
            </div>
            <fieldset className="min-w-0 space-y-3" {...fieldError("correct")}>
                <legend className="pb-2 text-sm font-medium">{multiple ? t("forms:selectAllCorrect") : t("forms:selectOneCorrect")}</legend>
                {options.map((option, index) => {
                    const number = index + 1
                    const selected = correct.includes(option.id)
                    const showDescription = Boolean(option.description) || expandedDescriptions.has(option.id)
                    const move = (optionId, position) => moveOption(id, optionId, position)
                    return (
                        <div key={option.id} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-md border p-2.5 sm:gap-3 sm:p-3 ${selected ? "bg-muted" : ""}`}
                            {...reorderTarget(scope, index, move, disabled)}>
                            <input type={multiple ? "checkbox" : "radio"} name={`correct-${id}`}
                                className="size-4 accent-primary" checked={selected}
                                aria-label={t("forms:optionCorrect", { position: number })}
                                onChange={event => selectCorrect(option.id, event.target.checked)} />
                            <div className="min-w-0 space-y-1.5">
                                <Input aria-label={t("forms:answerPosition", { position: number })} placeholder={t("forms:answer")} value={option.answer}
                                    onChange={event => updateOption(option.id, { answer: event.target.value })}
                                    {...fieldError("answer", option.id)} />
                                {showDescription ? <Textarea aria-label={t("forms:answerDescription", { position: number })}
                                    placeholder={t("forms:description")} value={option.description ?? ""} rows={2}
                                    ref={node => {
                                        if (node && focusDescription.current === option.id) {
                                            focusDescription.current = null
                                            node.focus()
                                        }
                                    }}
                                    onChange={event => updateOption(option.id, { description: event.target.value })}
                                    {...fieldError("description", option.id)} />
                                    : <Button type="button" variant="ghost" size="xs" className="h-auto min-h-6 max-w-full justify-start whitespace-normal text-left text-muted-foreground"
                                        aria-label={t("forms:addAnswerDescription", { position: number })} onClick={() => openDescription(option.id)}>
                                        <Plus /> {t("forms:addDescription")}
                                    </Button>}
                            </div>
                            <div className="flex flex-col items-center sm:flex-row">
                                <ReorderControls scope={scope} id={option.id} index={index} count={options.length}
                                    label={t("forms:optionPosition", { position: number })} move={move} disabled={disabled} />
                                {!trueFalse && <Button type="button" variant="outline" size="icon-sm"
                                    aria-label={t("forms:removeOption", { position: number })} disabled={options.length <= 2}
                                    onClick={() => removeOption(option.id)}><X /></Button>}
                            </div>
                        </div>
                    )
                })}
            </fieldset>
            {!trueFalse && <Button type="button" variant="outline" className="w-full" disabled={options.length >= MAX_OPTIONS} onClick={() => addOption(id)}>
                <Plus /> {t("forms:addOption")}
            </Button>}
        </fieldset>
    )
})
