import { DAY } from "./eventReminders.js"

export const reminderLedgerKey = userId => `studydesk:event-reminders:delivered:v1:${userId}`
export const reminderScheduleKey = userId => `studydesk:event-reminders:schedule:${userId}`
const RETENTION = 7 * DAY

export function createReminderLedger(userId, getStorage = () => globalThis.localStorage) {
    const key = reminderLedgerKey(userId)
    const memory = new Map()

    function save() {
        try { getStorage()?.setItem(key, JSON.stringify([...memory])) }
        catch { /* Continue deduplicating in this tab when storage is unavailable. */ }
    }

    function read(now) {
        try {
            const entries = JSON.parse(getStorage()?.getItem(key) ?? "[]")
            if (Array.isArray(entries)) {
                for (const entry of entries) {
                    if (Array.isArray(entry) && typeof entry[0] === "string" && Number.isFinite(entry[1])) {
                        memory.set(entry[0], Math.max(entry[1], memory.get(entry[0]) ?? -Infinity))
                    }
                }
            }
        } catch { /* Invalid persisted data does not erase the in-memory ledger. */ }

        let pruned = false
        for (const [id, presentedAt] of memory) {
            if (presentedAt < now - RETENTION) {
                memory.delete(id)
                pruned = true
            }
        }
        if (pruned) save()
        return memory
    }

    function record(reminders, now) {
        for (const { id } of reminders) memory.set(id, now)
        save()
    }

    return { read, record }
}
