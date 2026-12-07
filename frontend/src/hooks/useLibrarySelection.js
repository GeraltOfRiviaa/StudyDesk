import { useState } from "react"

const rowKey = ({ type = "tag", id }) => `${type}:${id}`

function emptySelection(viewKey) {
    return { viewKey, keys: new Set(), autoSelect: false, lastRows: null, lastLoadedKeys: new Set() }
}

export function useLibrarySelection(viewKey, query, ready) {
    const [unavailable, setUnavailable] = useState(() => new Set())
    const [selection, setSelection] = useState(() => emptySelection(viewKey))
    const current = selection.viewKey === viewKey ? selection : emptySelection(viewKey)
    const rows = ready ? query.items.filter(item => !unavailable.has(rowKey(item))) : []
    const keys = rows.map(rowKey)
    const selected = rows.filter(item => current.keys.has(rowKey(item))).map(item => ({ type: item.type ?? "tag", id: item.id }))
    const allSelected = keys.length > 0 && selected.length === keys.length

    if (selection.viewKey !== viewKey) setSelection(current)
    else if (ready && query.isSuccess && query.fetchStatus === "idle" && current.lastRows !== query.items) {
        // New arrivals inherit Select all until a row is explicitly deselected.
        const next = new Set(keys.filter(key => current.keys.has(key) ||
            (current.autoSelect && !current.lastLoadedKeys.has(key))))
        setSelection({ ...current, keys: next, lastRows: query.items, lastLoadedKeys: new Set(keys) })
    }

    function toggle(type, id) {
        setSelection(previous => {
            const keys = new Set(previous.keys)
            const key = rowKey({ type, id })
            if (keys.delete(key)) return { ...previous, keys, autoSelect: false }
            return { ...previous, keys: keys.add(key) }
        })
    }

    function toggleAll() {
        setSelection(previous => ({
            ...previous, keys: new Set(allSelected ? [] : keys), autoSelect: !allSelected,
            lastLoadedKeys: new Set(keys),
        }))
    }

    function removeCompleted(items) {
        if (!items.length) return
        const completed = new Set(items.map(rowKey))
        setUnavailable(previous => new Set([...previous, ...completed]))
        setSelection(previous => ({ ...previous, keys: new Set([...previous.keys].filter(key => !completed.has(key))) }))
    }

    return {
        rows, selected, keys: current.keys, toggle, toggleAll, allSelected,
        someSelected: selected.length > 0 && !allSelected,
        stopAutoSelect: () => setSelection(previous => ({ ...previous, autoSelect: false })),
        removeCompleted,
    }
}
