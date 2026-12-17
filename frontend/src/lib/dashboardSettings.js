import i18n from "../i18n/index.js"
export const MAX_FILTER_TAGS = 100
export const MAX_CONTAINER_TEXT = 150
export const VIEW_LABELS = { table: "dashboard:view_table", catalog: "dashboard:view_catalog", single: "dashboard:view_single", calendar: "dashboard:view_calendar" }

export function isListingView(view) {
    return view === "table" || view === "catalog"
}

export function hasFilterDraft(view) {
    return isListingView(view) || view === "calendar"
}

export function containerViews(type) {
    return type === "event" ? ["calendar", "single"] : ["table", "catalog", "single"]
}

export function settingsFields(view) {
    if (view === "single") return ["title", "item_id"]
    const fields = ["title", "filter_tags", "filter_match"]
    return view === "calendar" ? fields : [...fields, "filter_query", "sort", "order"]
}

export function containerSettings(item) {
    const settings = { filter_tags: [], filter_match: null, filter_query: "", sort: "updated_at", order: "desc",
        item_id: null, ...item }
    return Object.fromEntries(settingsFields(item.view).map(field => [field, settings[field]]))
}

export function changeFilterTags(draft, values) {
    const filter_tags = [...new Set(values)]
    if (filter_tags.length > MAX_FILTER_TAGS) return draft
    const filter_match = filter_tags.length ? draft.filter_match || "any" : null
    return { ...draft, filter_tags, filter_match: filter_match === "none" ? "any" : filter_match }
}

export function changeFilterMatch(draft, value) {
    if (value && value !== "none" && !draft.filter_tags.length) return draft
    return { ...draft, filter_match: value, filter_tags: !value || value === "none" ? [] : draft.filter_tags }
}

export function withoutUnavailableTags(settings, unavailable) {
    if (!settings.filter_tags?.some(id => unavailable.has(id))) return settings
    // Removing the final selected tag clears the restriction. An explicit "none"
    // already has an empty selection and therefore never enters this branch.
    return changeFilterTags(settings, settings.filter_tags.filter(id => !unavailable.has(id)))
}

function sameSetting(key, a, b) {
    if (key !== "filter_tags") return a === b
    return a.length === b.length && a.every(id => b.includes(id))
}

export function settingsPatch(view, base, draft) {
    const patch = {}
    for (const key of settingsFields(view)) {
        if (!sameSetting(key, base[key], draft[key])) patch[key] = draft[key]
    }
    // Tags and matching are validated together by the API.
    if ("filter_tags" in patch || "filter_match" in patch) {
        patch.filter_tags = draft.filter_tags
        patch.filter_match = draft.filter_match
    }
    return patch
}

export function settingsMatch(saved, patch) {
    return Object.keys(patch).every(key => sameSetting(key, saved[key], patch[key]))
}

export function settingsConflict(base, latest, patch) {
    return Object.keys(patch).some(key =>
        !sameSetting(key, base[key], latest[key]) && !sameSetting(key, patch[key], latest[key]))
}

export function dashboardFilterControls(item, drafts, working) {
    const { base, draft, unresolved, message } = drafts.get(item)
    const change = update => drafts.change(item, update)
    return {
        draft, unresolved, message, working, disabled: working || unresolved,
        dirty: Object.keys(settingsPatch(item.view, base, draft)).length > 0,
        change,
        setTags: values => change(previous => changeFilterTags(previous, values)),
        setMatch: value => change(previous => changeFilterMatch(previous, value)),
        reset: () => change(previous => ({
            ...previous, filter_tags: [], filter_match: null,
            ...(isListingView(item.view) ? { filter_query: "", sort: "updated_at", order: "desc" } : {}),
        })),
        save: () => drafts.save(item, unresolved),
        cancel: () => {
            if (!unresolved || window.confirm(i18n.t("dashboard:closeUncertainDraft"))) {
                drafts.cancel(item.id)
            }
        },
    }
}
