import { useTranslation } from "react-i18next"
import { cs, enUS } from "react-day-picker/locale"
import { DayPicker } from "react-day-picker"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "cn"

const calendarButton = "inline-flex size-8 items-center justify-center rounded-md outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-40"

function CalendarChevron({ orientation, className }) {
    const Icon = orientation === "left" ? ChevronLeft : ChevronRight
    return <Icon className={cn("size-4", className)} aria-hidden="true" />
}

// The shadcn Calendar pattern uses DayPicker for selection, focus, and keyboard navigation.
export function Calendar(props) {
    const { t, i18n } = useTranslation()
    const locale = i18n.resolvedLanguage === "cs" ? cs : enUS
    return (
        <DayPicker
            data-slot="calendar"
            locale={locale}
            weekStartsOn={1}
            labels={{ labelPrevious: () => t("events:previousMonth"), labelNext: () => t("events:nextMonth") }}
            classNames={{
                months: "relative w-max max-w-full",
                nav: "absolute inset-x-0 top-0 flex justify-between",
                button_previous: calendarButton,
                button_next: calendarButton,
                month_caption: "flex h-8 items-center justify-center px-9 text-sm font-medium",
                month_grid: "w-full border-collapse",
                weekday: "h-8 text-center text-xs font-normal text-muted-foreground",
                day: "p-0 text-center [&[data-selected=true]>button]:bg-primary [&[data-selected=true]>button]:text-primary-foreground",
                day_button: cn(calendarButton, "text-sm"),
                today: "font-semibold text-primary [&>button]:ring-1 [&>button]:ring-inset [&>button]:ring-border",
                outside: "text-muted-foreground",
                disabled: "opacity-40",
            }}
            components={{ Chevron: CalendarChevron }}
            {...props}
        />
    )
}
