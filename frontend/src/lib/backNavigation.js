import { parsePath } from "react-router-dom"

function internalLocation(destination) {
    const path = typeof destination === "string" ? parsePath(destination) : destination
    const { pathname, search = "", hash = "" } = path ?? {}
    if (typeof pathname !== "string" || !/^\/(?!\/)[^\\?#\t\r\n]*$/.test(pathname) ||
        typeof search !== "string" || (search && !search.startsWith("?")) ||
        typeof hash !== "string" || (hash && !hash.startsWith("#"))) return null
    return { pathname, search, hash }
}

export function withBackLocation(location, state = {}) {
    const origin = internalLocation(location)
    if (!origin) return state
    return { ...state, backLocation: { ...origin, state: location.state } }
}

export function backDestination(location, fallback) {
    const origin = location.state?.backLocation
    const target = internalLocation(origin)
    const sameLocation = target && target.pathname === location.pathname &&
        target.search === location.search && target.hash === location.hash
    // A recorded path gives us the origin without risking a browser Back into another site.
    if (target && !sameLocation) return { to: target, state: origin.state }
    return { to: internalLocation(fallback) ?? "/library" }
}
