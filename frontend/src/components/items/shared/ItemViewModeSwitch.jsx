import { Switch } from "@/components/ui/switch"

export function ItemViewModeSwitch({ name, viewMode, onViewModeChange, disabled }) {
    return (
        <label className="flex shrink-0 items-center gap-2">
            <Switch name={name} checked={viewMode} onCheckedChange={onViewModeChange} disabled={disabled} />
            View
        </label>
    )
}
