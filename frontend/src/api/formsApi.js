import { api } from "@/api/client"

const formPath = id => `/forms/${encodeURIComponent(id)}`
const attemptsPath = id => `${formPath(id)}/attempts`
const attemptPath = (id, attemptId) => `${attemptsPath(id)}/${encodeURIComponent(attemptId)}`
const resultsPath = id => `${formPath(id)}/responses`

export function createForm(metadata, { signal } = {}) {
    return api("/forms/", { method: "POST", json: metadata, signal })
}

export function getForm(id, { signal } = {}) {
    return api(formPath(id), { signal })
}

export async function getFormSummary(id, { signal } = {}) {
    const params = new URLSearchParams({ ids: id, limit: "1" })
    const items = await api(`/forms/?${params}`, { signal })
    if (!Array.isArray(items) || items.length > 1 || (items.length && items[0]?.id !== id)) {
        throw new Error("Unexpected form summary")
    }
    return items[0] ?? null
}

export function updateForm(id, metadata, { signal } = {}) {
    return api(formPath(id), { method: "PATCH", json: metadata, signal })
}

export function replaceFormQuestions(id, { questions, expected_questions_version, confirm = false }, { signal } = {}) {
    return api(`${formPath(id)}/questions`, {
        method: "PUT", json: { questions, expected_questions_version, confirm }, signal,
    })
}

export function deleteForm(id, { signal } = {}) {
    return api(formPath(id), { method: "DELETE", signal })
}

export function startFormAttempt(id, { signal } = {}) {
    return api(attemptsPath(id), { method: "POST", signal })
}

export function submitFormAttempt(id, attemptId, answers, { signal } = {}) {
    return api(`${attemptPath(id, attemptId)}/submit`, { method: "POST", json: { answers }, signal })
}

export function abandonFormAttempt(id, attemptId, { signal } = {}) {
    return api(attemptPath(id, attemptId), { method: "DELETE", signal })
}

export function listFormResults(id, { cursor, signal, limit = 100 } = {}) {
    const params = new URLSearchParams({ limit: String(limit) })
    if (cursor) params.set("cursor", cursor)
    return api(`${resultsPath(id)}?${params}`, { signal })
}

export function getFormResult(id, responseId, { signal } = {}) {
    return api(`${resultsPath(id)}/${encodeURIComponent(responseId)}`, { signal })
}

export async function resetFormResults(id, expectedRevision, { signal } = {}) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new RangeError("Invalid results revision")
    const params = new URLSearchParams({ expected_results_revision: String(expectedRevision) })
    const response = await api(`${resultsPath(id)}?${params}`, { method: "DELETE", responseType: "response", signal })
    if (response.status !== 204) throw new Error("Unconfirmed results reset")
}
