// Library invalidations also refresh concrete items displayed on the Dashboard.
export const itemPreviewKey = (userId, type, id) => ["library", userId, "item-preview", type, id]

export function refreshAccountQueries(queryClient, session, { library = true, tags = true, containers = false } = {}) {
    if (session.signal.aborted) return

    const refresh = []
    if (library) refresh.push(queryClient.invalidateQueries({ queryKey: ["library", session.userId] }))
    if (tags) refresh.push(queryClient.invalidateQueries({ queryKey: ["tags", session.userId] }))
    if (containers) refresh.push(queryClient.invalidateQueries({ queryKey: ["containers", session.userId, session.version], exact: true }))
    return Promise.all(refresh)
}
