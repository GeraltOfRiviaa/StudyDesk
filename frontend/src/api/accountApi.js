import { api } from "@/api/client"
import { apiErrorMessage } from "@/api/errors"
import i18n from "@/i18n"

export function authRateLimitMessage(response, t = i18n.t.bind(i18n)) {
    if (response?.status !== 429) return null

    const seconds = Number(response.headers.get("Retry-After"))
    if (!Number.isSafeInteger(seconds) || seconds <= 0) return t("errors:api.rate_limited")
    return t("errors:retryAfter", { count: seconds })
}

export async function identityConflictMessage(response) {
    if (!(response instanceof Response) || response.status !== 409) return null
    return apiErrorMessage(response, { fallback: i18n.t("errors:api.identity_conflict") })
}

export async function deleteAccount(password, { signal } = {}) {
    try {
        await api("/auth/me", { method: "DELETE", json: { password }, signal })
    } catch (error) {
        if (signal?.aborted) throw error
        const fallback = i18n.t("errors:accountDeleteFailed")
        if (error?.status === 401) throw new Error(i18n.t("errors:sessionExpired"), { cause: error })
        const retryMessage = authRateLimitMessage(error)
        if (retryMessage) throw new Error(retryMessage, { cause: error })

        const message = await apiErrorMessage(error, { fallback })
        throw new Error(message, { cause: error })
    }
}
