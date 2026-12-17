import i18n from "../i18n/index.js"

const payloads = new WeakMap()
const numericParams = ["min_length", "max_length", "gt", "ge", "lt", "le", "limit"]
const legacyCodes = new Map([
    ["Username already in use", "username_conflict"],
    ["Email already in use", "email_conflict"],
    ["Username or email already taken", "identity_conflict"],
])

export function readApiError(error) {
    if (!(error instanceof Response)) return Promise.resolve(null)
    // Keep the original body available to callers that inspect status and recovery metadata.
    if (!payloads.has(error)) {
        payloads.set(error, Promise.resolve().then(() => error.clone().json()).catch(() => null))
    }
    return payloads.get(error)
}

function translate(t, group, code, params = {}) {
    if (typeof code !== "string" || !/^[a-z][a-z0-9_]*$/.test(code)) return null
    const key = `errors:${group}.${code}`
    if (!i18n.exists(key)) return null
    const replace = Object.fromEntries(numericParams
        .filter(name => Number.isFinite(params?.[name]))
        .map(name => [name, params[name]]))
    return t(key, { replace })
}

export function formatValidationIssue(issue, t = i18n.t.bind(i18n)) {
    return translate(t, "validation", issue?.type, issue?.ctx) ?? t("errors:invalidValue")
}

export function formatApiError(error, payload, { t = i18n.t.bind(i18n), fallback } = {}) {
    if (error?.name === "AbortError") return null
    if (error instanceof TypeError) return t("errors:network")
    const detail = payload?.detail
    if (Array.isArray(detail) && detail.length) {
        return detail.map(issue => {
            const message = formatValidationIssue(issue, t)
            // Field paths can contain array indices. Prefer the closest documented field label.
            const location = Array.isArray(issue?.loc) ? issue.loc : []
            const field = location.slice(1).reverse().find(name =>
                typeof name === "string" && /^[a-z][a-z0-9_]*$/.test(name) && i18n.exists(`errors:fields.${name}`)
            )
            return field ? t("errors:fieldIssue", { field: t(`errors:fields.${field}`), message }) : message
        }).join("\n")
    }

    const code = payload?.code ?? detail?.code ?? legacyCodes.get(detail)
    return translate(t, "api", code, payload?.params)
        ?? translate(t, "validation", code, payload?.params) ?? fallback ?? t("errors:unexpected")
}

export async function apiErrorMessage(error, options) {
    return formatApiError(error, await readApiError(error), options)
}
