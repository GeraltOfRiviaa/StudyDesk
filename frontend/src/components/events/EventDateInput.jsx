import { useState } from "react"
import { CalendarDays } from "lucide-react"
import { TZDate } from "react-day-picker"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { FieldPopover } from "@/components/ui/field-popover"
import { Input } from "@/components/ui/input"
import { isLocalDate } from "@/lib/eventFields"

function calendarDate(value) {
    // Use UTC only as a carrier for the calendar day. The Event timezone is applied to the start separately.
    return isLocalDate(value) ? new TZDate(`${value}T12:00:00Z`, "UTC") : undefined
}

export function EventDateInput({ id, label, value, onSelectDate, inputProps, min, disabled, invalid, describedBy }) {
    const [open, setOpen] = useState(false)
    const selected = calendarDate(value)
    const earliest = min ? calendarDate(min) : undefined
    const formatId = `${id}-format`
    return (
        <>
            <div className="flex min-w-0 items-center gap-1">
                <Input {...inputProps} id={id} type="text" placeholder="YYYY-MM-DD" autoComplete="off"
                    value={value} disabled={disabled} aria-invalid={invalid}
                    aria-describedby={[formatId, describedBy].filter(Boolean).join(" ")} />
                <FieldPopover title={label} open={open} onOpenChange={setOpen}
                    trigger={<Button type="button" variant="outline" size="icon-sm" disabled={disabled} aria-label={`Choose ${label.toLowerCase()}`}>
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
            <span id={formatId} className="sr-only">Enter a date as YYYY-MM-DD or choose one from the calendar.</span>
        </>
    )
}
