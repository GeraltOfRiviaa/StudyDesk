export const SESSION_REVISION_KEY = "studydesk:session-revision"
let pendingChanges = 0

export const isSessionChangePending = () => pendingChanges > 0

export function readSessionRevision() {
    try { return globalThis.localStorage?.getItem(SESSION_REVISION_KEY) ?? null }
    catch { return null }
}

function markSessionChange() {
    try {
        // Other tabs share the cookie. Publish a distinct marker even for a failed or uncertain write.
        globalThis.localStorage?.setItem(SESSION_REVISION_KEY, `${Date.now()}:${Math.random()}`)
    } catch { /* Session requests still work when storage is disabled. */ }
    globalThis.dispatchEvent?.(new Event(SESSION_REVISION_KEY))
}

export function beginSessionChange() {
    pendingChanges += 1
    markSessionChange()
    return () => {
        pendingChanges -= 1
        markSessionChange()
    }
}
