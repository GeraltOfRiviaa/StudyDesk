import { useQuery } from "@tanstack/react-query"
import { fetchFilePreview } from "@/api/filesApi"
import { useUser } from "@/context/AuthContext"
import { isNoteImageType } from "@/lib/noteMarkdown"

export function noteImageOptions(session, id) {
    return {
        queryKey: ["library", session?.userId, "note-image", id],
        queryFn: async ({ signal }) => {
            const blob = await fetchFilePreview(id, { signal: AbortSignal.any([signal, session.signal]) })
            if (!isNoteImageType(blob.type)) throw new Error("Unexpected note image content type")
            return blob
        },
        enabled: !!(session && id),
        staleTime: 30_000,
        gcTime: 60_000,
        retry: false,
    }
}

export function useNoteImage(id) {
    const { session } = useUser()
    return useQuery(noteImageOptions(session, id))
}
