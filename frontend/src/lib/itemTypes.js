import { CalendarDays, ClipboardList, File, FileText } from "lucide-react"

export const ITEM_TYPES = {
    note: { type: "note", collection: "notes", label: "Note", pluralLabel: "Notes", Icon: FileText, canCreate: true },
    file: { type: "file", collection: "files", label: "File", pluralLabel: "Files", Icon: File, canCreate: true },
    form: { type: "form", collection: "forms", label: "Form", pluralLabel: "Forms", Icon: ClipboardList, canCreate: true },
    // Events can be listed and linked before their editor is available.
    event: { type: "event", collection: "events", label: "Event", pluralLabel: "Events", Icon: CalendarDays, canCreate: false, canOpen: false },
}

export function isItemModalAvailable(type, action) {
    const item = ITEM_TYPES[type]
    if (action === "create") return item?.canCreate !== false
    if (action === "update") return item?.canOpen !== false
    return true
}
