import { Temporal } from "@js-temporal/polyfill"
import { eventDefaults, eventEnd, formatLocalDate, localEventStart, repetitionSummary } from "@/lib/eventFields"
import { reminderLabel } from "@/lib/eventReminders"

export function EventView({ event }) {
    const { date, time, timezone, duration, repeat, reminders, description } = eventDefaults(event)
    // Measure elapsed minutes from the saved instant so DST changes affect the displayed clock time correctly.
    const end = eventEnd(Temporal.Instant.from(event.start_time), duration, timezone)?.toInstant()
    const localEnd = end && localEventStart(end, timezone)

    return (
        <>
            {description.trim() && <p className="whitespace-pre-wrap wrap-anywhere">{description}</p>}
            <dl className="space-y-3 text-sm">
                <div>
                    <dt className="text-muted-foreground">Event date</dt>
                    <dd>
                        <time dateTime={date}>{formatLocalDate(date)}</time>
                        {localEnd && localEnd.date !== date && <> – <time dateTime={localEnd.date}>{formatLocalDate(localEnd.date)}</time></>}
                    </dd>
                </div>
                <div>
                    <dt className="text-muted-foreground">Time</dt>
                    <dd className="wrap-anywhere">
                        <time dateTime={event.start_time}>{time}</time>
                        {end && <> – <time dateTime={end.toString()}>{localEnd.time}</time></>}
                        {" "}<span className="text-muted-foreground">({timezone})</span>
                        {duration !== null && !end && <span className="block text-muted-foreground">End time unavailable.</span>}
                    </dd>
                </div>
                <div>
                    <dt className="text-muted-foreground">Recurrence</dt>
                    <dd>{repetitionSummary(repeat)}{repeat.enabled && repeat.end === "never" && " No end date."}</dd>
                </div>
                {reminders.length > 0 && (
                    <div>
                        <dt className="text-muted-foreground">Reminders</dt>
                        <dd><ul>{reminders.map(offset => <li key={offset}>{reminderLabel(offset)}</li>)}</ul></dd>
                    </div>
                )}
            </dl>
        </>
    )
}
