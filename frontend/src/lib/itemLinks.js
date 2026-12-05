const linkKey = link => `${link.item_type}:${link.item_id.toLowerCase()}`

export function sameItemLinks(first, second) {
    const keys = new Set(second.map(linkKey))
    return first.length === keys.size && first.every(link => keys.has(linkKey(link)))
}

export function rebaseItemLinks(latest, previous, draft) {
    // Apply the user's additions and removals to the refreshed list after a partial save.
    const before = new Set(previous.map(linkKey))
    const selected = new Set(draft.map(linkKey))
    const remaining = latest.filter(link => !before.has(linkKey(link)) || selected.has(linkKey(link)))
    const retained = new Set(remaining.map(linkKey))
    return [...remaining, ...draft.filter(link => !before.has(linkKey(link)) && !retained.has(linkKey(link)))]
}
