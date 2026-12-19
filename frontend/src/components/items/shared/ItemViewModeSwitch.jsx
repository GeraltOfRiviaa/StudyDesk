import { useTranslation } from "react-i18next"
import { Switch } from "@/components/ui/switch"

export function ItemViewModeSwitch({ name, viewMode, onViewModeChange, disabled }) {
    const { t } = useTranslation()
    return (
        <label className="flex shrink-0 items-center gap-2">
            <Switch name={name} checked={viewMode} onCheckedChange={onViewModeChange} disabled={disabled}
                data-tour={name?.replace("-view-mode", "-view-switch")} />
            {t("shared:view")}
        </label>
    )
}
