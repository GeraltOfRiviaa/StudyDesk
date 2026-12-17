import { CalendarDays, ClipboardList, File, FileText } from "lucide-react"

export const ITEM_TYPES = {
    note: { type: "note", collection: "notes", Icon: FileText, canCreate: true },
    file: { type: "file", collection: "files", Icon: File, canCreate: true },
    form: { type: "form", collection: "forms", Icon: ClipboardList, canCreate: true },
    event: { type: "event", collection: "events", Icon: CalendarDays, canCreate: true, canOpen: true },
}

export function isItemModalAvailable(type, action) {
    const item = ITEM_TYPES[type]
    if (action === "create") return item?.canCreate !== false
    if (action === "update") return item?.canOpen !== false
    return true
}
