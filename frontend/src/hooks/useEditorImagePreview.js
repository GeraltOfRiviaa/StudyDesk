import { useCallback, useLayoutEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { useUser } from "@/context/AuthContext"
import { noteImageOptions } from "@/hooks/useNoteImage"
import { noteImageId } from "@/lib/noteMarkdown"

const svgNamespace = "http://www.w3.org/2000/svg"

function missingImage(label) {
    const svg = document.createElementNS(svgNamespace, "svg")
    svg.setAttribute("viewBox", "0 0 230 36")
    svg.setAttribute("width", "230")
    svg.setAttribute("height", "36")
    const frame = document.createElementNS(svgNamespace, "rect")
    for (const [key, value] of Object.entries({ width: "230", height: "36", rx: "6", fill: "#e5e7eb" })) frame.setAttribute(key, value)
    const text = document.createElementNS(svgNamespace, "text")
    text.setAttribute("x", "10")
    text.setAttribute("y", "23")
    text.setAttribute("font-family", "sans-serif")
    text.setAttribute("font-size", "14")
    text.setAttribute("fill", "#1f2937")
    text.textContent = label
    svg.append(frame, text)
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" })
}

export function useEditorImagePreview() {
    const { t } = useTranslation("library")
    const { session } = useUser()
    const queryClient = useQueryClient()
    const images = useRef(null)
    const label = t("markdownImageUnavailable")

    useLayoutEffect(() => {
        const scope = { requests: new Map(), urls: [], closed: false }
        images.current = scope
        return () => {
            scope.closed = true
            for (const url of scope.urls) URL.revokeObjectURL(url)
        }
    }, [session, label])

    return useCallback(source => {
        const scope = images.current
        if (!scope || scope.closed || !session) return Promise.resolve("")
        const id = noteImageId(source)
        const key = id ?? "unavailable"

        function createUrl(blob) {
            if (scope.closed || session.signal.aborted) return ""
            const url = URL.createObjectURL(blob)
            scope.urls.push(url)
            return url
        }

        if (!scope.requests.has("unavailable")) {
            scope.requests.set("unavailable", Promise.resolve(createUrl(missingImage(label))))
        }
        if (!scope.requests.has(key)) {
            scope.requests.set(key, queryClient.fetchQuery(noteImageOptions(session, id))
                .then(createUrl, () => scope.requests.get("unavailable")))
        }
        return scope.requests.get(key)
    }, [session, label, queryClient])
}
