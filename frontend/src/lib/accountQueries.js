// Library invalidations also refresh concrete items displayed on the Dashboard.
export const itemPreviewKey = (userId, type, id) => ["library", userId, "item-preview", type, id]
export const calendarQueryKey = userId => ["library", userId, "calendar"]

export function refreshAccountQueries(queryClient, session, { library = true, tags = true, containers = false } = {}) {
    if (session.signal.aborted) return

    const refresh = []
    if (library) {
        // Cancel even a first load without cached data. A stale page scan should not survive a write.
        void queryClient.cancelQueries({ queryKey: calendarQueryKey(session.userId) })
        refresh.push(queryClient.invalidateQueries({ queryKey: ["library", session.userId] }))
    }
    if (tags) refresh.push(queryClient.invalidateQueries({ queryKey: ["tags", session.userId] }))
    if (containers) refresh.push(queryClient.invalidateQueries({ queryKey: ["containers", session.userId, session.version], exact: true }))
    return Promise.all(refresh)
}
