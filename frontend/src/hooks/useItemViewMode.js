import { useTranslation } from "react-i18next"
import { useCallback, useState } from "react"

export function useItemViewMode({ itemType, isDirty, resetDraft, isBlocked }) {
    const [viewMode, setViewMode] = useState(true)
    const { t } = useTranslation()
    const canDiscardDraft = useCallback(() =>
        !isDirty || window.confirm(t("shared:discardDraft", { item: t(`shared:draft_${itemType}`) })), [isDirty, itemType, t])

    function onViewModeChange(nextViewMode) {
        if (nextViewMode === viewMode || isBlocked()) return
        if (nextViewMode) {
            if (!canDiscardDraft()) return
            resetDraft()
        }
        setViewMode(nextViewMode)
    }

    return { viewMode, onViewModeChange, canDiscardDraft }
}
