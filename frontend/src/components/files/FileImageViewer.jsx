import { formatPercentage } from "@/i18n/regional"
import { useTranslation } from "react-i18next"
import { useCallback, useRef, useState } from "react"
import { Download, Minus, Plus, RotateCcw, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"

export function FileImageViewer({ url, filename, onDownload, downloading, disabled }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [zoom, setZoom] = useState(1)
    const [size, setSize] = useState(null)
    const [space, setSpace] = useState(null)
    const drag = useRef(null)

    // The dialog mounts its portal after opening, so observe when the viewport actually attaches.
    const observeViewport = useCallback(element => {
        if (!element) return
        const resize = new ResizeObserver(([entry]) => {
            setSpace({ width: entry.contentRect.width, height: entry.contentRect.height })
        })
        resize.observe(element)
        return () => resize.disconnect()
    }, [])

    function changeOpen(nextOpen) {
        setOpen(nextOpen)
        if (!nextOpen) {
            setZoom(1)
            drag.current = null
        }
    }

    // Scale the layout box so the zoomed edges stay reachable by native scrolling.
    const fit = size && space ? Math.min(1, space.width / size.width, space.height / size.height) : null
    const dimensions = fit === null ? undefined : { width: size.width * fit * zoom, height: size.height * fit * zoom }

    function startPan(event) {
        if (zoom === 1 || event.pointerType !== "mouse" || event.button !== 0 || event.target.tagName !== "IMG") return
        const element = event.currentTarget
        drag.current = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop }
        element.setPointerCapture(event.pointerId)
    }

    function movePan(event) {
        const start = drag.current
        if (!start) return
        event.currentTarget.scrollLeft = start.left + start.x - event.clientX
        event.currentTarget.scrollTop = start.top + start.y - event.clientY
    }

    return (
        <Dialog open={open} onOpenChange={changeOpen}>
            <DialogTrigger disabled={disabled} render={<Button type="button" variant="outline" size="sm" />}>
                {t("files:openPreview")}
            </DialogTrigger>
            <DialogContent
                showCloseButton={false}
                className="top-0! left-0! flex! h-dvh w-screen max-w-none! translate-x-0! translate-y-0! flex-col gap-2 rounded-none p-3 sm:p-4"
            >
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <DialogTitle className="min-w-0 wrap-anywhere">{filename}</DialogTitle>
                    <div className="flex flex-wrap items-center gap-1">
                        <Button type="button" variant="outline" size="icon-sm" aria-label={t("files:zoomOut")} disabled={zoom === 1} onClick={() => setZoom(value => Math.max(1, value - 0.5))}>
                            <Minus aria-hidden="true" />
                        </Button>
                        <output className="w-12 text-center tabular-nums" aria-label={t("files:zoom")}>{formatPercentage(zoom * 100, 0)}</output>
                        <Button type="button" variant="outline" size="icon-sm" aria-label={t("files:zoomIn")} disabled={zoom === 3} onClick={() => setZoom(value => Math.min(3, value + 0.5))}>
                            <Plus aria-hidden="true" />
                        </Button>
                        <Button type="button" variant="outline" size="icon-sm" aria-label={t("files:resetZoom")} onClick={() => setZoom(1)}>
                            <RotateCcw aria-hidden="true" />
                        </Button>
                        <Button type="button" variant="outline" size="sm" onClick={onDownload} disabled={downloading}>
                            {downloading ? <Spinner aria-hidden="true" /> : <Download aria-hidden="true" />}
                            {t("files:download")}
                        </Button>
                        <DialogClose render={<Button type="button" variant="outline" size="icon-sm" aria-label={t("files:closePreview")} />}>
                            <X aria-hidden="true" />
                        </DialogClose>
                    </div>
                </div>
                <div
                    ref={observeViewport}
                    role="region"
                    aria-label={t("files:imagePreview")}
                    tabIndex={0} // NOSONAR -- Focus lets keyboard users scroll the zoomed image.
                    className="min-h-0 min-w-0 flex-1 overflow-auto rounded-md bg-muted"
                    onPointerDown={startPan}
                    onPointerMove={movePan}
                    onLostPointerCapture={() => { drag.current = null }}
                >
                    <div className="flex min-h-full w-max min-w-full items-center justify-center">
                        <img
                            src={url}
                            alt={filename}
                            draggable={false}
                            onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                            style={dimensions}
                            className={`block max-w-none shrink-0 select-none ${dimensions ? "" : "invisible"} ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
                        />
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}
