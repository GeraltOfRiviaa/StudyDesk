import { useTranslation } from "react-i18next"
import { Search as SearchIcon, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"

export function Search({
    value = "",
    onChange,
    placeholder,
    maxLength,
    disabled,
    label,
    compact = false,
}) {
    const { t } = useTranslation()
    return (
        <div className="relative w-full">
            <SearchIcon
                className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
            />

            <Input
                disabled={disabled}
                aria-label={label}
                value={value}
                onChange={e => onChange?.(e.target.value)}
                placeholder={placeholder ?? t("library:search")}
                maxLength={maxLength}
                className={compact ? "h-8 pl-8 pr-8 text-sm" : "pl-9 pr-9"}
            />

            {value && (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("library:clearSearch")}
                    disabled={disabled}
                    className="absolute right-1 top-1/2 -translate-y-1/2 size-7"
                    onClick={() => onChange?.("")}
                >
                    <X className="size-4" />
                </Button>
            )}
        </div>
    )
}
