import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { getEvent } from "@/api/eventsApi"
import { getFile } from "@/api/filesApi"
import { getFormSummary } from "@/api/formsApi"
import { getNote } from "@/api/notesApi"
import { useUser } from "@/context/AuthContext"
import { itemPreviewKey } from "@/lib/accountQueries"

const readers = { note: getNote, file: getFile, form: getFormSummary, event: getEvent }

function useItemRead(type, id, editor, enabled = true) {
    const { session } = useUser()
    const read = readers[type]
    return useQuery({
        queryKey: itemPreviewKey(session?.userId, type, id),
        enabled: enabled && !!(session && id && read),
        queryFn: ({ signal }) => read(id, { signal: AbortSignal.any([signal, session.signal]) }),
        retry: false,
        refetchOnMount: editor ? "always" : true,
        refetchOnWindowFocus: editor ? false : "always",
        refetchOnReconnect: editor ? false : "always",
    })
}

export function useItemPreview(type, id) {
    return useItemRead(type, id, false)
}

export function useItemEditorDetail(type, id) {
    const [opened, setOpened] = useState(false)
    // Read once to initialize the editor. An active shortcut can still refresh the shared query.
    const detail = useItemRead(type, id, true, !opened)
    if (!opened && detail.isSuccess && detail.isFetchedAfterMount) setOpened(true)
    return {
        data: opened ? detail.data : undefined,
        isError: detail.isFetchedAfterMount && detail.isError,
        refetch: detail.refetch,
    }
}
