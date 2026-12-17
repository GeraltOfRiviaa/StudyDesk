import { useTranslation } from "react-i18next"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ITEM_TYPES } from "@/lib/itemTypes"
import {
    DropdownMenu,
    DropdownMenuGroup,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuCheckboxItem,
    DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"

const itemTypes = Object.values(ITEM_TYPES)

export function ItemTypesButton({
    size,
    value = [],
    onChange,
    disabled = false,
}) {
    const { t } = useTranslation()
    const allSelected = value.length === 0

    const toggleType = (type) => {
        const next = value.includes(type)
            ? value.filter(item => item !== type)
            : [...value, type]

        // An empty array represents all collections
        onChange?.(
            next.length === itemTypes.length ? [] : next
        )
    }

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                disabled={disabled}
                render={
                    <Button
                        variant="outline"
                        size={size}
                        className="px-2"
                    >
                        <ChevronDown data-icon="inline-start" />

                        {t("library:types")} {value.length > 0 && `(${value.length})`}
                    </Button>
                }
            />

            <DropdownMenuContent>
                <DropdownMenuGroup>
                    <DropdownMenuCheckboxItem
                        checked={allSelected}
                        onCheckedChange={() => onChange?.([])}
                    >
                        {t("library:all")}
                    </DropdownMenuCheckboxItem>

                    <DropdownMenuSeparator />

                    {itemTypes.map(({ collection, type }) => (
                        <DropdownMenuCheckboxItem
                            key={collection}
                            checked={value.includes(collection)}
                            onCheckedChange={() => toggleType(collection)}
                        >
                            {t(`shared:${type}`)}
                        </DropdownMenuCheckboxItem>
                    ))}
                </DropdownMenuGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
