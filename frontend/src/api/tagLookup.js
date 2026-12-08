import { api } from "./client.js"

export function tagIdBatches(ids) {
    const canonical = [...new Set(ids.map(id => id.toLowerCase()))].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
    const batches = []
    for (let start = 0; start < canonical.length; start += 100) batches.push(canonical.slice(start, start + 100))
    return batches
}

export async function lookupTagBatch(ids, signal) {
    const tags = await api("/tags/lookup", { method: "POST", json: { ids }, signal, cache: "no-store" })
    if (!Array.isArray(tags) || tags.some(tag => !ids.includes(tag?.id))) throw new Error("Invalid tag lookup response")
    return tags
}

export function missingTagIds(ids, tags) {
    const found = new Set(tags.map(tag => tag.id))
    return ids.filter(id => !found.has(id))
}

export async function findUnavailableTags(ids, signal) {
    const batches = tagIdBatches(ids)
    const results = await Promise.all(batches.map(batch => lookupTagBatch(batch, signal)))
    signal.throwIfAborted()
    return new Set(batches.flatMap((batch, index) => missingTagIds(batch, results[index])))
}
