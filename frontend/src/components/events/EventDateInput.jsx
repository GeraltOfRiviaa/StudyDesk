import { useTranslation } from "react-i18next"
import { useState } from "react"
import { CalendarDays } from "lucide-react"
import { TZDate } from "react-day-picker"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { FieldPopover } from "@/components/ui/field-popover"
import { Input } from "@/components/ui/input"
import { dateDraft, editableDatePattern, formatDateDraft, isCalendarDate } from "@/i18n/regional"

function calendarDate(value) {
    // Use UTC only as a carrier for the calendar day. The Event timezone is applied to the start separately.
    return isCalendarDate(value) ? new TZDate(`${value}T12:00:00Z`, "UTC") : undefined
}

export function EventDateInput({ id, label, value, onSelectDate, inputProps, min, disabled, invalid, describedBy }) {
    const { t, i18n } = useTranslation()
    const language = i18n.resolvedLanguage
    const pattern = editableDatePattern(language)
    const [open, setOpen] = useState(false)
    const selected = calendarDate(value)
    const earliest = min ? calendarDate(min) : undefined
    const formatId = `${id}-format`
    return (
        <>
            <div className="flex min-w-0 items-center gap-1">
                <Input {...inputProps} id={id} type="text" placeholder={pattern} autoComplete="off" inputMode="text"
                    value={formatDateDraft(value, language)}
                    onChange={event => onSelectDate(dateDraft(event.target.value, language))} disabled={disabled} aria-invalid={invalid}
                    aria-describedby={[formatId, describedBy].filter(Boolean).join(" ")} />
                <FieldPopover title={label} open={open} onOpenChange={setOpen}
                    trigger={<Button type="button" variant="outline" size="icon-sm" disabled={disabled} aria-label={t("events:chooseDate", { label: label.toLocaleLowerCase() })}>
                        <CalendarDays aria-hidden="true" />
                    </Button>}>
                    <Calendar mode="single" required autoFocus timeZone="UTC" selected={selected}
                        defaultMonth={selected && (!earliest || selected >= earliest) ? selected : earliest}
                        startMonth={earliest ?? calendarDate("0001-01-01")} endMonth={calendarDate("9999-12-01")}
                        disabled={earliest ? { before: earliest } : undefined}
                        onSelect={day => {
                            if (!day) return
                            onSelectDate(day.toISOString().slice(0, 10))
                            setOpen(false)
                        }} />
                </FieldPopover>
            </div>
            <span id={formatId} className="sr-only">{t("events:dateHint", { pattern })}</span>
        </>
    )
}
