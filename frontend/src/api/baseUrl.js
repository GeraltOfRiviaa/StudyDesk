export const LOCAL_API_URL = "http://localhost:8000"

export function trimTrailingSlashes(value) {
    let end = value.length
    while (end > 0 && value[end - 1] === "/") end--
    return value.slice(0, end)
}

export function normalizeApiBase(value) {
    const configured = value?.trim()
    if (!configured) return ""

    const base = trimTrailingSlashes(configured)
    if (base && !/[\\\s?#]/.test(configured)) {
        // An ingress can serve the API under a same-origin prefix such as /api.
        if (base.startsWith("/") && !base.startsWith("//")) return base
        if (/^https?:\/\/[^/]/i.test(base)) {
            try {
                const url = new URL(base)
                if (!url.username && !url.password) return trimTrailingSlashes(url.href)
            } catch {
                // Invalid absolute URLs use the same configuration error.
            }
        }
    }
    throw new Error("VITE_API_URL must be an HTTP(S) URL or a same-origin API prefix such as /api.")
}
