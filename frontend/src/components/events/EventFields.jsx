import { useId, useState } from "react"
import { useWatch } from "react-hook-form"
import { Popover } from "@base-ui/react/popover"
import { ChevronDown, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldError, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
    browserTimezone, durationTotal, eventEnd, FREQUENCIES, localEventStart, MAX_EVENT_REMINDERS,
    MAX_REMINDER_MINUTES, repetitionSummary, resolveEventStart, WEEKDAYS,
} from "@/lib/eventFields"

const zoneNames = Intl.supportedValuesOf?.("timeZone") ?? []
const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-ring disabled:opacity-50"
const reminderPresets = [[0, "At event start"], [5, "5 minutes before"], [15, "15 minutes before"],
    [30, "30 minutes before"], [60, "1 hour before"], [1440, "1 day before"]]
const reminderLabel = value => reminderPresets.find(([offset]) => offset === value)?.[1] ?? `${value} minutes before`

function DurationPicker({ register, duration, error, disabled }) {
    const id = useId()
    const total = durationTotal(duration)
    const label = total ? [
        [Math.floor(total / 1440), "d"], [Math.floor(total % 1440 / 60), "h"], [total % 60, "min"],
    ].filter(([value]) => value).map(([value, unit]) => `${value} ${unit}`).join(" ") : "Set the duration"

    return (
        <Field data-invalid={!!error}>
            <FieldLabel>Duration</FieldLabel>
            <Popover.Root>
                <Popover.Trigger render={<Button type="button" variant="outline" disabled={disabled}
                    aria-label={`Duration, ${label}`} aria-describedby={error ? `${id}-error` : undefined}
                    className="w-full justify-between px-2.5" />}>
                    <span className="truncate">{label}</span><ChevronDown aria-hidden="true" />
                </Popover.Trigger>
                <Popover.Portal>
                    <Popover.Positioner sideOffset={6} align="start" className="z-50">
                        <Popover.Popup className="grid max-w-[calc(100vw-2rem)] gap-3 rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
                            <Popover.Title className="text-sm font-medium">Set duration</Popover.Title>
                            <div className="grid grid-cols-3 gap-2">
                                {[["days", "Days"], ["hours", "Hours", 23], ["minutes", "Minutes", 59]].map(([key, title, max]) => (
                                    <Field key={key}>
                                        <FieldLabel htmlFor={`${id}-${key}`}>{title}</FieldLabel>
                                        <Input {...register(`duration.${key}`)} id={`${id}-${key}`} type="number"
                                            min="0" max={max} step="1" inputMode="numeric" disabled={disabled} />
                                    </Field>
                                ))}
                            </div>
                            <Popover.Close render={<Button type="button" size="sm" variant="outline" className="justify-self-end" />}>
                                Done
                            </Popover.Close>
                        </Popover.Popup>
                    </Popover.Positioner>
                </Popover.Portal>
            </Popover.Root>
            {error && <FieldError id={`${id}-error`} errors={[error]} />}
        </Field>
    )
}

function RepetitionFields({ register, setValue, repeat, startDate, errors, disabled }) {
    const id = useId()
    function toggleDay(day, checked) {
        const next = checked ? [...repeat.days, day] : repeat.days.filter(value => value !== day)
        setValue("repeat.days", next, { shouldDirty: true })
    }

    return (
        <FieldSet className="gap-3 rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
                <FieldLabel htmlFor={`${id}-repeat`}>Repeat event</FieldLabel>
                <Switch id={`${id}-repeat`} aria-label="Repeat event" checked={repeat.enabled} disabled={disabled}
                    onCheckedChange={enabled => setValue("repeat.enabled", enabled, { shouldDirty: true })} />
            </div>
            {repeat.enabled && <>
                <div className="grid grid-cols-2 gap-3">
                    <Field>
                        <FieldLabel htmlFor={`${id}-type`}>Frequency</FieldLabel>
                        <select {...register("repeat.type")} id={`${id}-type`} className={selectClass} disabled={disabled}>
                            {Object.keys(FREQUENCIES).map(type => <option key={type} value={type}>{type[0].toUpperCase() + type.slice(1)}</option>)}
                        </select>
                    </Field>
                    <Field data-invalid={!!errors.interval}>
                        <FieldLabel htmlFor={`${id}-interval`}>Repeat every</FieldLabel>
                        <Input {...register("repeat.interval")} id={`${id}-interval`} type="number" min="1" max="365"
                            step="1" inputMode="numeric" disabled={disabled} aria-invalid={!!errors.interval} />
                        {errors.interval && <FieldError errors={[errors.interval]} />}
                    </Field>
                </div>
                {repeat.type === "weekly" && <FieldSet className="gap-2" data-invalid={!!errors.weekdays}>
                    <FieldLegend variant="label">Weekdays</FieldLegend>
                    <div className="flex flex-wrap gap-x-3 gap-y-2">
                        {WEEKDAYS.map(([code, name]) => (
                            <label key={code} className="inline-flex items-center gap-1.5 text-sm">
                                <Checkbox aria-label={name} checked={repeat.days.includes(code)} disabled={disabled}
                                    onCheckedChange={checked => toggleDay(code, checked)} />
                                {name.slice(0, 3)}
                            </label>
                        ))}
                    </div>
                    {errors.weekdays && <FieldError errors={[errors.weekdays]} />}
                </FieldSet>}
                <div className="grid grid-cols-2 gap-3">
                    <Field>
                        <FieldLabel htmlFor={`${id}-end`}>Ends</FieldLabel>
                        <select {...register("repeat.end")} id={`${id}-end`} className={selectClass} disabled={disabled}>
                            <option value="never">Never</option><option value="until">Until a date</option>
                        </select>
                    </Field>
                    {repeat.end === "until" && <Field data-invalid={!!errors.until}>
                        <FieldLabel htmlFor={`${id}-until`}>Until date</FieldLabel>
                        <Input {...register("repeat.until")} id={`${id}-until`} type="date" min={startDate || undefined}
                            max="9999-12-31" aria-invalid={!!errors.until} disabled={disabled} />
                        {errors.until && <FieldError errors={[errors.until]} />}
                    </Field>}
                </div>
                <p className="text-sm text-muted-foreground" aria-live="polite">{repetitionSummary(repeat)}</p>
            </>}
        </FieldSet>
    )
}

function ReminderFields({ reminders, onChange, error, disabled }) {
    const id = useId()
    const [custom, setCustom] = useState(false)
    const [offset, setOffset] = useState("")
    const [customError, setCustomError] = useState("")
    const full = reminders.length >= MAX_EVENT_REMINDERS

    function addReminder(value) {
        if (disabled || full || reminders.includes(value)) return
        onChange([...reminders, value])
        setCustom(false)
        setOffset("")
        setCustomError("")
    }

    function addCustom() {
        const value = Number(offset)
        if (!/^\d+$/.test(offset) || !Number.isInteger(value) || value > MAX_REMINDER_MINUTES) {
            setCustomError("Enter whole minutes from 0 to 40,320.")
        } else if (reminders.includes(value)) {
            setCustomError("This reminder is already set.")
        } else {
            addReminder(value)
        }
    }

    return (
        <FieldSet className="gap-2">
            <FieldLabel htmlFor={`${id}-reminder`}>Reminders</FieldLabel>
            {reminders.length > 0 && <div className="flex flex-wrap gap-2">
                {reminders.map(offset => (
                    <Badge key={offset} variant="secondary" className="gap-1">
                        {reminderLabel(offset)}
                        <button type="button" aria-label={`Remove reminder ${reminderLabel(offset)}`} disabled={disabled}
                            className="rounded-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                            onClick={() => onChange(reminders.filter(value => value !== offset))}>
                            <X size={12} aria-hidden="true" />
                        </button>
                    </Badge>
                ))}
            </div>}
            <select id={`${id}-reminder`} value="" onChange={event => {
                if (event.target.value === "custom") setCustom(true)
                else if (event.target.value !== "") addReminder(Number(event.target.value))
            }} className={selectClass} disabled={disabled || full}>
                <option value="" disabled>{full ? "Five reminders set" : "Add reminder"}</option>
                {reminderPresets.map(([value, label]) => <option key={value} value={value} disabled={reminders.includes(value)}>{label}</option>)}
                <option value="custom">Custom offset</option>
            </select>
            {custom && !full && <Field>
                <FieldLabel htmlFor={`${id}-custom`}>Minutes before the event</FieldLabel>
                <div className="flex gap-2">
                    <Input id={`${id}-custom`} type="number" min="0" max={MAX_REMINDER_MINUTES} step="1" inputMode="numeric"
                        value={offset} disabled={disabled} aria-invalid={!!customError} onChange={event => {
                            setOffset(event.target.value)
                            setCustomError("")
                        }} />
                    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={addCustom}>Add</Button>
                </div>
                {customError && <FieldError>{customError}</FieldError>}
            </Field>}
            {error && <FieldError errors={[error]} />}
        </FieldSet>
    )
}

export function EventFields({ form, anchor, onAnchorChange, disabled }) {
    const id = useId()
    const { register, control, getValues, setValue, formState: { errors } } = form
    const [date, time, timezone, duration, repeat, reminders] = useWatch({
        control, name: ["date", "time", "timezone", "duration", "repeat", "reminders"],
    })
    const zones = [...new Set(["UTC", browserTimezone(), ...zoneNames, timezone])].sort()
    let end = null
    try {
        end = eventEnd(resolveEventStart({ date, time, timezone }, anchor), durationTotal(duration), timezone)
    } catch {
        // The resolver reports errors when the user submits; incomplete drafts have no preview.
    }

    function changeTimezone(nextZone) {
        let nextStart
        try {
            nextStart = resolveEventStart(getValues(), anchor)
        } catch {
            // An incomplete or invalid wall time remains in the inputs for the user to finish.
        }
        if (nextStart) {
            const local = localEventStart(nextStart, nextZone)
            onAnchorChange(nextStart.toString())
            setValue("date", local.date, { shouldDirty: true })
            setValue("time", local.time, { shouldDirty: true })
        }
        setValue("timezone", nextZone, { shouldDirty: true })
    }

    return (
        <>
            <Field data-invalid={!!errors.title}>
                <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
                <Input {...register("title")} id={`${id}-title`} placeholder="Event title" disabled={disabled} aria-invalid={!!errors.title} />
                {errors.title && <FieldError errors={[errors.title]} />}
            </Field>
            <Field data-invalid={!!errors.description}>
                <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
                <Textarea {...register("description")} id={`${id}-description`} placeholder="Description…" disabled={disabled}
                    aria-invalid={!!errors.description} className="min-h-24" />
                {errors.description && <FieldError errors={[errors.description]} />}
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field data-invalid={!!errors.date}>
                    <FieldLabel htmlFor={`${id}-date`}>Start date</FieldLabel>
                    <Input {...register("date")} id={`${id}-date`} type="date" max="9999-12-31" disabled={disabled} aria-invalid={!!errors.date} />
                    {errors.date && <FieldError errors={[errors.date]} />}
                </Field>
                <DurationPicker register={register} duration={duration} error={errors.duration} disabled={disabled} />
                <Field data-invalid={!!errors.time}>
                    <FieldLabel htmlFor={`${id}-time`}>Start time</FieldLabel>
                    <Input {...register("time")} id={`${id}-time`} type="time" step="0.001" disabled={disabled} aria-invalid={!!errors.time} />
                    {errors.time && <FieldError errors={[errors.time]} />}
                </Field>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field data-invalid={!!errors.timezone}>
                    <FieldLabel htmlFor={`${id}-zone`}>Timezone</FieldLabel>
                    <select id={`${id}-zone`} value={timezone} onChange={event => changeTimezone(event.target.value)}
                        className={selectClass} disabled={disabled} aria-invalid={!!errors.timezone}>
                        {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
                    </select>
                    {errors.timezone && <FieldError errors={[errors.timezone]} />}
                </Field>
                <div className="grid content-start gap-2">
                    <span className="text-sm font-medium">Calculated end</span>
                    <output aria-label="Calculated end" className="min-h-9 rounded-md border px-2.5 py-2 text-sm text-muted-foreground">
                        {end ? end.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }) : "—"}
                    </output>
                </div>
            </div>
            <RepetitionFields register={register} setValue={setValue} repeat={repeat} startDate={date} errors={errors} disabled={disabled} />
            <ReminderFields reminders={reminders} error={errors.reminders} disabled={disabled}
                onChange={next => setValue("reminders", next, { shouldDirty: true })} />
        </>
    )
}
