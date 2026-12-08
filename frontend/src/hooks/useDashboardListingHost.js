import { useEffectEvent, useLayoutEffect, useRef, useState } from "react"

function firstVisibleCard(viewport) {
    const top = viewport.getBoundingClientRect().top
    return [...viewport.querySelectorAll("[data-catalog-card]")].find(card => card.getBoundingClientRect().bottom > top)
}

export function useDashboardListingHost(slot, revision, keepCard = false) {
    const [host] = useState(() => {
        const node = document.createElement("div")
        node.className = "flex h-full min-h-0 flex-col"
        return node
    })
    const position = useRef(null)
    const width = useRef(null)
    const restored = useRef(null)

    function remember(viewport) {
        const card = keepCard && viewport.scrollTop > 0 ? firstVisibleCard(viewport) : null
        position.current = {
            revision, top: viewport.scrollTop, card: card?.dataset.catalogCard,
            offset: card ? card.getBoundingClientRect().top - viewport.getBoundingClientRect().top : 0,
        }
    }

    const restore = useEffectEvent(() => {
        const viewport = host.querySelector("[data-listing-scroll]")
        if (!viewport) return
        width.current = viewport.clientWidth
        const saved = position.current
        if (saved?.revision !== revision) return
        const previousTop = viewport.scrollTop
        const card = saved.card && [...viewport.querySelectorAll("[data-catalog-card]")]
            .find(element => element.dataset.catalogCard === saved.card)
        if (card) {
            const bounds = card.getBoundingClientRect()
            // Clamp the old offset if a wider card now has fewer lines.
            const offset = Math.min(viewport.clientHeight - 1, Math.max(1 - bounds.height, saved.offset))
            viewport.scrollTop += bounds.top - viewport.getBoundingClientRect().top - offset
        } else viewport.scrollTop = saved.top
        if (viewport.scrollTop !== previousTop) restored.current = { viewport, top: viewport.scrollTop }
    })

    useLayoutEffect(() => {
        if (!slot) return
        // The host survives grid remounts, so cursor and row state stay mounted.
        slot.append(host)
        restore()
        const observer = keepCard ? new ResizeObserver(() => {
            const viewport = host.querySelector("[data-listing-scroll]")
            if (viewport && viewport.clientWidth !== width.current) restore()
        }) : null
        observer?.observe(slot)
        return () => {
            observer?.disconnect()
            host.remove()
        }
    }, [slot, host, keepCard])

    return {
        host,
        onScroll(event) {
            const viewport = event.currentTarget
            // A reflow can clamp scrollTop before ResizeObserver restores the anchor.
            if (!host.isConnected || (keepCard && viewport.clientWidth !== width.current)) return
            // Keep the anchor through consecutive reflows until the user scrolls.
            if (restored.current?.viewport === viewport && restored.current.top === viewport.scrollTop) return
            restored.current = null
            remember(viewport)
        },
    }
}
