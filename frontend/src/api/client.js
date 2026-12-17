import { LOCAL_API_URL, normalizeApiBase, trimTrailingSlashes } from "./baseUrl"
import { readApiError } from "./errors.js"
import { beginSessionChange } from "../lib/sessionRevision.js"

const apiBase = normalizeApiBase(import.meta.env.VITE_API_URL) || LOCAL_API_URL
const AUTH_CONTROL_PATHS = new Set(["/auth/login", "/auth/register", "/auth/logout", "/auth/user"])
let sessionVerification

export function getApiUrl(path) {
    return apiBase + path
}

export function registerSessionVerification({ capture, verify }) {
    const registration = { capture, verify }
    sessionVerification = registration
    return () => {
        if (sessionVerification === registration) sessionVerification = undefined
    }
}

export async function api(path, { method = "GET", json, body, responseType = "json", ...rest } = {}) {
    const pathname = trimTrailingSlashes(path.split(/[?#]/, 1)[0])
    // Auth control requests must bypass the observer, especially the status check itself.
    const verification = AUTH_CONTROL_PATHS.has(pathname) ? undefined : sessionVerification
    const scope = verification?.capture()
    const changesCookie = (method === "POST" && (pathname === "/auth/login" || pathname === "/auth/logout")) ||
        (method === "DELETE" && pathname === "/auth/me")
    const finishSessionChange = changesCookie ? beginSessionChange() : undefined
    let res
    try {
        res = await fetch(getApiUrl(path), {
            method,
            credentials: "include",
            headers: json ? { "Content-Type": "application/json" } : undefined,
            body: json ? JSON.stringify(json) : body,
            ...rest,
        })
    } finally {
        finishSessionChange?.()
    }
    if (res.status === 401 && scope && verification === sessionVerification) {
        try {
            await verification.verify(scope)
        } catch {
            // Verification is best effort. The original response belongs to the caller.
        }
    }
    if (!res.ok) {
        void readApiError(res)
        throw res
    }
    if (responseType === "response") return res
    return res.status === 204 ? null : res.json()
}
