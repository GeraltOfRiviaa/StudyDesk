import { useTranslation } from "react-i18next"
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem
} from "@/components/ui/dropdown-menu";

export function AddItemButton({ size, onSelectType, items, onImportGift }) {
    const { t } = useTranslation()
    return (
        <DropdownMenu>
            <DropdownMenuTrigger render={
                <Button size={size} variant="outline" aria-label={t("library:addItem")}
                    data-tour={items.some(({ type }) => type !== "tag") ? "library-add" : undefined}>
                    <PlusIcon />
                </Button>
            }>
            </DropdownMenuTrigger>

            <DropdownMenuContent>
                {items.map(({ type, disabled }) => (
                    <DropdownMenuItem
                        key={type}
                        data-tour={`library-create-${type}`}
                        disabled={disabled}
                        onClick={() => onSelectType(type)}
                    >
                        {t(`shared:${type}`)}
                    </DropdownMenuItem>
                ))}
                {onImportGift && <DropdownMenuItem onClick={onImportGift}>
                    {t("forms:gift.import")}
                </DropdownMenuItem>}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
