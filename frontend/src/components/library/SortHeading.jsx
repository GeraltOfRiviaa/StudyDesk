import { useTranslation } from "react-i18next"
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"

export function SortHeading({ field, label, sort, order, disabled, onSort, className }) {
    const { t } = useTranslation()
    const active = sort === field
    const Icon = active ? (order === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown
    return (
        <div role="columnheader" aria-sort={active ? (order === "asc" ? "ascending" : "descending") : undefined}
            className={cn("min-w-0", className)}>
            <Button type="button" size="xs" variant="ghost" disabled={disabled}
                aria-label={t("library:sortByField", { label: label.toLocaleLowerCase() })} onClick={() => onSort(field, active && order === "asc" ? "desc" : "asc")}>
                {label}<Icon aria-hidden="true" />
            </Button>
        </div>
    )
}
