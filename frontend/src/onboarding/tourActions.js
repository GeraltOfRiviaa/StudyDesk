export const tourActionEvent = "studydesk:tour-action"

// Publish only confirmed actions. Rendered controls and clicks alone cannot confirm a write.
export function reportTourAction(action, detail) {
    window.dispatchEvent(new CustomEvent(tourActionEvent, { detail: { action, detail } }))
}
