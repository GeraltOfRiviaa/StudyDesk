import { api } from "@/api/client"

export function getOnboarding(signal) {
    return api("/auth/onboarding", { signal, cache: "no-store" })
}

export function updateOnboarding(walkthrough, signal) {
    return api(`/auth/onboarding/${walkthrough ? "complete" : "skip"}`, {
        method: "POST",
        json: walkthrough ? { walkthrough } : undefined,
        signal,
    })
}
