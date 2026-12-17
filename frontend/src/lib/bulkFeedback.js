import i18n from "../i18n/index.js"

export function bulkTagFeedback({ matched, modified }, action) {
    return {
        title: i18n.t(action === "added"
            ? (modified ? "library:tagsAdded" : "library:noTagsAdded")
            : (modified ? "library:tagsCleared" : "library:noTagsCleared")),
        description: i18n.t("library:matchedChanged", { modified, count: matched }),
        type: modified > 0 && modified === matched ? "success" : "info",
    }
}

export function bulkLinkFeedback({ deleted }) {
    return deleted
        ? { title: i18n.t("library:removedLinks", { count: deleted }), type: "success" }
        : { title: i18n.t("library:noLinksRemoved"), type: "info" }
}

export function bulkDeleteFeedback({ deleted, skipped }) {
    return {
        title: i18n.t(deleted ? "library:bulkDeleted" : "library:nothingDeleted"),
        description: i18n.t("library:bulkDeletedCounts", { deleted, skipped }),
        type: deleted > 0 && !skipped ? "success" : "info",
    }
}
