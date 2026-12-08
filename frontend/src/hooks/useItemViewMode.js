import { useCallback, useState } from "react"

export function useItemViewMode({ itemType, isDirty, resetDraft, isBlocked }) {
    const [viewMode, setViewMode] = useState(true)
    const canDiscardDraft = useCallback(() =>
        !isDirty || window.confirm(`Discard unsaved changes to this ${itemType}?`), [isDirty, itemType])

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
