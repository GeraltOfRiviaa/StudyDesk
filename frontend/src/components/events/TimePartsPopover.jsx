import { useTranslation } from "react-i18next"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { FieldPopover } from "@/components/ui/field-popover"
import { Input } from "@/components/ui/input"

const units = {
    days: { label: "events:days" }, hours: { label: "events:hours", max: 23 }, minutes: { label: "events:minutes", max: 59 },
}

export function TimePartsPopover({ title, trigger, parts, onApply, onClear }) {
    const { t } = useTranslation()
    const id = useId()
    const [open, setOpen] = useState(false)
    const [draft, setDraft] = useState(parts)
    const [error, setError] = useState("")
    const keys = Object.keys(parts)

    function apply() {
        const message = onApply(draft)
        if (message) setError(message)
        else setOpen(false)
    }

    return (
        <FieldPopover title={title} trigger={trigger} open={open} onOpenChange={next => {
            if (next) {
                setDraft(parts)
                setError("")
            }
            setOpen(next)
        }}>
            <div className={keys.length === 2 ? "grid grid-cols-2 gap-2" : "grid grid-cols-3 gap-2"}>
                {keys.map(key => (
                    <Field key={key}>
                        <FieldLabel htmlFor={`${id}-${key}`}>{t(units[key].label)}</FieldLabel>
                        <Input id={`${id}-${key}`} type="number" min="0" max={units[key].max} step="1" inputMode="numeric"
                            value={draft[key]} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
                            onChange={event => {
                                setDraft({ ...draft, [key]: event.target.value })
                                setError("")
                            }} onKeyDown={event => {
                                if (event.key === "Enter") {
                                    event.preventDefault()
                                    apply()
                                }
                            }} />
                    </Field>
                ))}
            </div>
            {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
            <div className="flex flex-wrap justify-end gap-2">
                {onClear && <Button type="button" variant="ghost" size="sm" onClick={() => { onClear(); setOpen(false) }}>{t("events:removeDuration")}</Button>}
                <Button type="button" variant="outline" size="sm" onClick={apply}>{t("events:done")}</Button>
            </div>
        </FieldPopover>
    )
}
