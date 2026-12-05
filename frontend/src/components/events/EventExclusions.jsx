import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { formatLocalDate, isLocalDate, MAX_EVENT_EXCLUSIONS } from "@/lib/eventFields"

export function EventExclusions({ event, onChange, disabled, error }) {
    const id = useId()
    const [date, setDate] = useState("")
    const excluded = [...event.exceptions].sort()
    const atLimit = excluded.length >= MAX_EVENT_EXCLUSIONS
    const alreadyExcluded = excluded.includes(date)

    async function exclude() {
        if (disabled || atLimit || alreadyExcluded || !isLocalDate(date)) return
        if (await onChange(date, true)) setDate("")
    }

    return (
        <FieldSet className="gap-3 rounded-md border p-3">
            <FieldLegend variant="label">Excluded dates</FieldLegend>
            <p className="text-sm text-muted-foreground">Saved schedule in {event.timezone}.</p>
            <FieldLabel htmlFor={`${id}-date`}>Occurrence date</FieldLabel>
            <div className="flex flex-wrap gap-2">
                <Input id={`${id}-date`} type="date" max="9999-12-31" value={date} onChange={event => setDate(event.target.value)}
                    disabled={disabled} className="min-w-36 flex-1" />
                <Button type="button" size="sm" variant="outline" onClick={exclude}
                    disabled={disabled || atLimit || alreadyExcluded || !isLocalDate(date)}>Exclude</Button>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {atLimit && <p className="text-sm text-muted-foreground">300 dates excluded. Restore a date before adding another.</p>}
            {excluded.length > 0 && <ul className="max-h-44 divide-y overflow-y-auto">
                {excluded.map(value => (
                    <li key={value} className="flex items-center justify-between gap-2 py-1 text-sm">
                        <time dateTime={value}>{formatLocalDate(value)}</time>
                        <Button type="button" size="sm" variant="ghost" aria-label={`Restore ${value}`} disabled={disabled}
                            onClick={() => onChange(value, false)}>Restore</Button>
                    </li>
                ))}
            </ul>}
        </FieldSet>
    )
}
