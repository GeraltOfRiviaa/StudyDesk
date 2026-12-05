import * as z from "zod"

function timeLimit(minutes, seconds) {
    if (minutes === "" && seconds === "") return null
    if (!/^\d*$/.test(minutes) || !/^\d*$/.test(seconds) || Number(seconds) > 59) return NaN
    const total = Number(minutes) * 60 + Number(seconds)
    return total >= 1 && total <= 36000 ? total : NaN
}

export const FormMetadataSchema = z.object({
    title: z.string().trim().min(1, "Title is required").refine(
        title => Array.from(title).length <= 150, "Maximum 150 characters.",
    ),
    description: z.string().refine(
        text => !text.trim() || Array.from(text).length <= 600, "Maximum 600 characters.",
    ),
    minutes: z.string(),
    seconds: z.string(),
    tags: z.array(z.string()).max(100, "Select up to 100 tags."),
}).refine(
    ({ minutes, seconds }) => !Number.isNaN(timeLimit(minutes, seconds)),
    { path: ["seconds"], message: "Enter a whole time from 1 second to 600 minutes, with seconds from 0 to 59." },
)

export function formDefaults(form = {}) {
    const limit = form.time_to_finish
    return {
        title: form.title ?? "",
        description: form.description ?? "",
        minutes: limit == null ? "" : String(Math.floor(limit / 60)),
        seconds: limit == null ? "" : String(limit % 60),
        tags: form.tags ?? [],
        links: [],
    }
}

export function formMetadata(fields) {
    return {
        title: fields.title.trim(),
        description: fields.description.trim() ? fields.description : null,
        time_to_finish: timeLimit(fields.minutes, fields.seconds),
        tags: fields.tags,
    }
}

export function metadataPatch(fields, saved) {
    const next = formMetadata(fields)
    const patch = {}
    const savedTitle = saved.title.trim()
    for (const key of ["title", "description", "time_to_finish"]) {
        const previous = key === "title" ? savedTitle : saved[key] ?? null
        if (next[key] !== previous) patch[key] = next[key]
    }
    const currentTags = new Set(saved.tags)
    if (next.tags.length !== currentTags.size || next.tags.some(id => !currentTags.has(id))) {
        patch.tags = next.tags
    }
    return patch
}

const linkKey = link => `${link.item_type}:${link.item_id.toLowerCase()}`

export function sameFormLinks(first, second) {
    const keys = new Set(second.map(linkKey))
    return first.length === keys.size && first.every(link => keys.has(linkKey(link)))
}

export function rebaseFormLinks(latest, previous, draft) {
    // Reapply the user's additions and removals to the refreshed list after a partial save.
    const before = new Set(previous.map(linkKey))
    const selected = new Set(draft.map(linkKey))
    const remaining = latest.filter(link => !before.has(linkKey(link)) || selected.has(linkKey(link)))
    const retained = new Set(remaining.map(linkKey))
    return [...remaining, ...draft.filter(link => !before.has(linkKey(link)) && !retained.has(linkKey(link)))]
}
