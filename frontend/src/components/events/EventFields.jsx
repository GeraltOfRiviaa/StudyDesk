import { formatDate } from "@/i18n/regional"
import { useTranslation } from "react-i18next"
import { useId } from "react"
import { useController, useWatch } from "react-hook-form"
import { ChevronDown, Clock, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { EventDateInput } from "./EventDateInput"
import { TimePartsPopover } from "./TimePartsPopover"
import {
    browserTimezone, durationParts, durationTotal, eventEnd, FREQUENCIES, localEventStart, MAX_EVENT_REMINDERS,
    MAX_REMINDER_MINUTES, repetitionSummary, resolveEventStart, WEEKDAYS,
} from "@/lib/eventFields"
import { REMINDER_PRESETS, reminderLabel } from "@/lib/eventReminders"

const zoneNames = Intl.supportedValuesOf?.("timeZone") ?? []
const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-ring disabled:opacity-50"

function DurationPicker({ duration, onChange, error, disabled }) {
    const { t } = useTranslation()
    const id = useId()
    const parts = durationParts(duration)
    const formatted = [[parts.days, "d"], [parts.hours, "h"], [parts.minutes, "min"]]
        .filter(([value]) => Number(value)).map(([value, unit]) => `${value} ${unit}`).join(" ")
    const label = duration === null ? t("events:noDuration") : formatted || t("events:durationSet")
    return (
        <Field data-invalid={!!error}>
            <FieldLabel>{t("events:duration")}</FieldLabel>
            <TimePartsPopover title={t("events:setDuration")} parts={parts}
                trigger={<Button type="button" variant="outline" disabled={disabled}
                    aria-label={t("events:durationLabel", { label })} aria-describedby={error ? `${id}-error` : undefined}
                    className="w-full min-w-0 justify-between px-2.5">
                    <span className="truncate">{label}</span><ChevronDown aria-hidden="true" />
                </Button>}
                onApply={draft => {
                    const minutes = durationTotal(draft)
                    if (minutes === null) return t("events:durationHint")
                    onChange(minutes)
                }} onClear={duration === null ? undefined : () => onChange(null)} />
            {error && <FieldError id={`${id}-error`} errors={[error]} />}
        </Field>
    )
}

function RepetitionFields({ register, setValue, untilField, repeat, startDate, errors, disabled }) {
    const { t } = useTranslation()
    const id = useId()
    function toggleDay(day, checked) {
        const next = checked ? [...repeat.days, day] : repeat.days.filter(value => value !== day)
        setValue("repeat.days", next, { shouldDirty: true })
    }

    return (
        <FieldSet className="gap-3 rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
                <FieldLabel htmlFor={`${id}-repeat`}>{t("events:repeatEvent")}</FieldLabel>
                <Switch id={`${id}-repeat`} aria-label={t("events:repeatEvent")} checked={repeat.enabled} disabled={disabled}
                    onCheckedChange={enabled => setValue("repeat.enabled", enabled, { shouldDirty: true })} />
            </div>
            {repeat.enabled && <>
                <div className="grid grid-cols-2 gap-3">
                    <Field>
                        <FieldLabel htmlFor={`${id}-type`}>{t("events:frequency")}</FieldLabel>
                        <select {...register("repeat.type")} id={`${id}-type`} className={selectClass} disabled={disabled}>
                            {Object.keys(FREQUENCIES).map(type => <option key={type} value={type}>{t(`events:frequency_${type}`)}</option>)}
                        </select>
                    </Field>
                    <Field data-invalid={!!errors.interval}>
                        <FieldLabel htmlFor={`${id}-interval`}>{t("events:repeatEvery")}</FieldLabel>
                        <Input {...register("repeat.interval")} id={`${id}-interval`} type="number" min="1" max="365"
                            step="1" inputMode="numeric" disabled={disabled} aria-invalid={!!errors.interval} />
                        {errors.interval && <FieldError errors={[errors.interval]} />}
                    </Field>
                </div>
                {repeat.type === "weekly" && <FieldSet className="gap-2" data-invalid={!!errors.weekdays}>
                    <FieldLegend variant="label">{t("events:weekdays")}</FieldLegend>
                    <div className="flex flex-wrap gap-x-3 gap-y-2">
                        {WEEKDAYS.map(([code]) => (
                            <label key={code} className="inline-flex items-center gap-1.5 text-sm">
                                <Checkbox aria-label={t(`events:weekday_${code}`)} checked={repeat.days.includes(code)} disabled={disabled}
                                    onCheckedChange={checked => toggleDay(code, checked)} />
                                {t(`events:weekday_${code}`).slice(0, 3)}
                            </label>
                        ))}
                    </div>
                    {errors.weekdays && <FieldError errors={[errors.weekdays]} />}
                </FieldSet>}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field>
                        <FieldLabel htmlFor={`${id}-end`}>{t("events:ends")}</FieldLabel>
                        <select {...register("repeat.end")} id={`${id}-end`} className={selectClass} disabled={disabled}>
                            <option value="never">{t("events:never")}</option><option value="until">{t("events:untilDate")}</option>
                        </select>
                    </Field>
                    {repeat.end === "until" && <Field data-invalid={!!errors.until}>
                        <FieldLabel htmlFor={`${id}-until`}>{t("events:lastDate")}</FieldLabel>
                        <EventDateInput id={`${id}-until`} label={t("events:lastDate")} value={repeat.until} min={startDate}
                            inputProps={untilField} invalid={!!errors.until} disabled={disabled}
                            describedBy={errors.until ? `${id}-until-error` : undefined}
                            onSelectDate={untilField.onChange} />
                        {errors.until && <FieldError id={`${id}-until-error`} errors={[errors.until]} />}
                    </Field>}
                </div>
                <p className="text-sm text-muted-foreground" aria-live="polite">{repetitionSummary(repeat)}</p>
            </>}
        </FieldSet>
    )
}

function ReminderFields({ reminders, onChange, error, disabled }) {
    const { t } = useTranslation()
    const id = useId()
    const full = reminders.length >= MAX_EVENT_REMINDERS

    function addReminder(value) {
        if (disabled || full || reminders.includes(value)) return
        onChange([...reminders, value])
    }

    return (
        <FieldSet className="gap-2">
            <FieldLabel htmlFor={`${id}-reminder`}>{t("events:reminders")}</FieldLabel>
            {reminders.length > 0 && <div className="flex flex-wrap gap-2">
                {reminders.map(offset => (
                    <Badge key={offset} variant="secondary" className="gap-1">
                        {reminderLabel(offset)}
                        <button type="button" aria-label={t("events:removeReminder", { time: reminderLabel(offset) })} disabled={disabled}
                            className="rounded-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                            onClick={() => onChange(reminders.filter(value => value !== offset))}>
                            <X size={12} aria-hidden="true" />
                        </button>
                    </Badge>
                ))}
            </div>}
            <div className="flex flex-wrap gap-2">
                <select id={`${id}-reminder`} value="" onChange={event => addReminder(Number(event.target.value))}
                    className={`${selectClass} flex-1`} disabled={disabled || full}>
                    <option value="" disabled>{full ? t("events:fiveReminders") : t("events:addReminder")}</option>
                    {REMINDER_PRESETS.map(([value]) => <option key={value} value={value} disabled={reminders.includes(value)}>{reminderLabel(value)}</option>)}
                </select>
                <TimePartsPopover title={t("events:customReminder")} parts={durationParts(null)}
                    trigger={<Button type="button" variant="outline" disabled={disabled || full}>{t("events:customOffset")}</Button>}
                    onApply={draft => {
                        const value = durationTotal(draft, { min: 0, max: MAX_REMINDER_MINUTES })
                        if (value === null) return t("events:reminderOffsetHint")
                        if (reminders.includes(value)) return t("events:duplicateReminder")
                        addReminder(value)
                    }} />
            </div>
            {error && <FieldError errors={[error]} />}
        </FieldSet>
    )
}

export function EventFields({ form, anchor, onAnchorChange, disabled }) {
    const { t } = useTranslation()
    const id = useId()
    const { register, control, getValues, setValue, trigger, formState: { errors } } = form
    const { field: dateField } = useController({ control, name: "date" })
    const { field: untilField } = useController({ control, name: "repeat.until" })
    const [date, time, timezone, duration, repeat, reminders] = useWatch({
        control, name: ["date", "time", "timezone", "duration", "repeat", "reminders"],
    })
    const zones = [...new Set(["UTC", browserTimezone(), ...zoneNames, timezone])].sort((a, b) => a.localeCompare(b))
    let end = null
    if (duration !== null) {
        try {
            end = eventEnd(resolveEventStart({ date, time, timezone }, anchor), duration, timezone)
        } catch {
            // The resolver reports errors when the user submits; incomplete drafts have no preview.
        }
    }
    const timeInput = register("time")
    const [hours = "", minutes = ""] = time.split(":")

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
                <FieldLabel htmlFor={`${id}-title`}>{t("library:title")}</FieldLabel>
                <Input {...register("title")} id={`${id}-title`} placeholder={t("events:eventTitle")} disabled={disabled} aria-invalid={!!errors.title} />
                {errors.title && <FieldError errors={[errors.title]} />}
            </Field>
            <Field data-invalid={!!errors.description}>
                <FieldLabel htmlFor={`${id}-description`}>{t("events:description")}</FieldLabel>
                <Textarea {...register("description")} id={`${id}-description`} placeholder={t("events:descriptionPlaceholder")} disabled={disabled}
                    aria-invalid={!!errors.description} className="min-h-24" />
                {errors.description && <FieldError errors={[errors.description]} />}
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field data-invalid={!!errors.date}>
                    <FieldLabel htmlFor={`${id}-date`}>{t("events:startDate")}</FieldLabel>
                    <EventDateInput id={`${id}-date`} label={t("events:startDate")} value={date} inputProps={dateField}
                        disabled={disabled} invalid={!!errors.date} describedBy={errors.date ? `${id}-date-error` : undefined}
                        onSelectDate={dateField.onChange} />
                    {errors.date && <FieldError id={`${id}-date-error`} errors={[errors.date]} />}
                </Field>
                <DurationPicker duration={duration} error={errors.duration} disabled={disabled}
                    onChange={value => setValue("duration", value, { shouldDirty: true, shouldValidate: true })} />
                <Field data-invalid={!!errors.time}>
                    <FieldLabel htmlFor={`${id}-time`}>{t("events:startTime")}</FieldLabel>
                    <div className="flex min-w-0 items-center gap-1">
                        <Input {...timeInput} id={`${id}-time`} type="text" placeholder="09:30" autoComplete="off"
                            onBlur={event => { void timeInput.onBlur(event); if (time) void trigger("time") }}
                            disabled={disabled} aria-invalid={!!errors.time}
                            aria-describedby={errors.time ? `${id}-time-help ${id}-time-error` : `${id}-time-help`} />
                        <TimePartsPopover title={t("events:setStartTime")} parts={{ hours, minutes }}
                            trigger={<Button type="button" variant="outline" size="icon-sm" aria-label={t("events:chooseStartTime")} disabled={disabled}>
                                <Clock aria-hidden="true" />
                            </Button>}
                            onApply={draft => {
                                if ([draft.hours, draft.minutes].some(value => !/^\d+$/.test(value)) ||
                                    Number(draft.hours) > 23 || Number(draft.minutes) > 59) {
                                    return t("events:timeHint")
                                }
                                const value = [draft.hours, draft.minutes].map(part => String(Number(part)).padStart(2, "0")).join(":")
                                setValue("time", value, { shouldDirty: true, shouldValidate: true })
                            }} />
                    </div>
                    <FieldDescription id={`${id}-time-help`}>{t("events:clockFormat")}</FieldDescription>
                    {errors.time && <FieldError id={`${id}-time-error`} errors={[errors.time]} />}
                </Field>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field data-invalid={!!errors.timezone}>
                    <FieldLabel htmlFor={`${id}-zone`}>{t("events:timezone")}</FieldLabel>
                    <select id={`${id}-zone`} value={timezone} onChange={event => changeTimezone(event.target.value)}
                        className={selectClass} disabled={disabled} aria-invalid={!!errors.timezone}>
                        {zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
                    </select>
                    {errors.timezone && <FieldError errors={[errors.timezone]} />}
                </Field>
                {end && <div className="grid content-start gap-2">
                    <span className="text-sm font-medium">{t("events:calculatedEnd")}</span>
                    <output aria-label={t("events:calculatedEnd")} className="min-h-9 rounded-md border px-2.5 py-2 text-sm text-muted-foreground">
                        {formatDate(end.epochMilliseconds, { dateStyle: "medium", timeStyle: "medium", timeZone: timezone })}
                    </output>
                </div>}
            </div>
            <RepetitionFields register={register} setValue={setValue} untilField={untilField} repeat={repeat} startDate={date} errors={errors} disabled={disabled} />
            <ReminderFields reminders={reminders} error={errors.reminders} disabled={disabled}
                onChange={next => setValue("reminders", next, { shouldDirty: true })} />
        </>
    )
}
