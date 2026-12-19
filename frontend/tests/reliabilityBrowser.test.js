import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { after, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { build, createServer, preview } from "vite"
import { sameQuestions } from "../src/lib/questionBuilder.js"

const executable = process.env.STUDYDESK_TEST_CHROME
let dependencyCache
let fixtureBuild

after(async () => {
    if (!dependencyCache) return
    const cache = await realpath(await dependencyCache)
    if (path.dirname(cache) === await realpath(os.tmpdir()) && path.basename(cache).startsWith("studydesk-browser-cache-")) {
        await rm(cache, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    }
})
const designScreenshots = process.env.STUDYDESK_FORM_DESIGN_SCREENSHOTS
const stamp = "2026-01-01T00:00:00Z"
const id = number => number.toString(16).padStart(24, "0")
const layoutVersions = { desktop: "d".repeat(64), tablet: "a".repeat(64), mobile: "b".repeat(64) }
const itemViewSwitch = '[data-slot="dialog-header"] [role="switch"]'
const resultResetButtons = '[data-slot="dialog-content"]:has([data-slot="dialog-description"]) [data-slot="dialog-footer"] button'

function makeFixture() {
    const fixture = {
        owner: "alice", authStatus: 503, loginStatus: 200,
        requests: [], details: [], creation: null, probes: new Map(), heldChecks: [],
    }
    const namedTag = (number, name) => ({ id: id(number), name, color: "#345678", created_at: stamp, updated_at: stamp })
    fixture.tags = [
        namedTag(1, "Twin"), namedTag(2, "Twin"),
        ...Array.from({ length: 30 }, (_, index) => namedTag(index + 3, "Topic " + index)),
        namedTag(33, "Late tag"),
    ]
    const note = owner => ({
        id: id(owner === "alice" ? 1000 : 1001), type: "note",
        title: owner + " note", content: owner + " private content", tags: [],
        created_at: stamp, updated_at: stamp,
    })

    fixture.middleware = (req, res, next) => {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const reminderCheck = route === "/auth/user" && req.headers["cache-control"] === "no-cache"
        fixture.requests.push({ route, cursor: url.searchParams.get("cursor"), owner: fixture.owner, method: req.method, reminderCheck })
        function send(data, status = 200, headers = {}) {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json", ...headers })
            res.end(JSON.stringify(data))
        }
        if (fixture.shortcutResponse?.(send, route, url, req.method)) return
        if (route === "/auth/user") {
            const { authStatus, owner } = fixture
            const result = authStatus === 200
                ? { id: id(owner === "alice" ? 901 : 902), username: owner, email: owner + "@example.com", created_at: stamp }
                : { detail: "Fixture status" }
            if (!fixture.holdChecks || reminderCheck) return send(result, authStatus)
            const check = { closed: false, release: () => send(result, authStatus) }
            res.on("close", () => { check.closed = true })
            fixture.heldChecks.push(check)
            return
        }
        if (route === "/auth/logout") {
            fixture.authStatus = 401
            return send({ ok: true })
        }
        if (route === "/auth/login") {
            if (fixture.loginStatus === 401) return send({ detail: "Invalid credentials" }, 401)
            fixture.authStatus = 503
            return send({ ok: true })
        }
        if (route === "/auth/me" && req.method === "DELETE") {
            fixture.authStatus = 401
            return send(null, 204)
        }
        if (route === "/library") return fixture.libraryResponse
            ? fixture.libraryResponse(send, url) : send({ items: [note(fixture.owner)], has_more: false })
        if (route.startsWith("/containers/") && fixture.containerResponse) return fixture.containerResponse(res, send, req, route)
        if (route === "/containers/") return send({ items: [], layout_versions: layoutVersions })
        if (route.startsWith("/bulk/") && fixture.bulkResponse) {
            let body = ""
            req.on("data", data => { body += data })
            req.on("end", () => fixture.bulkResponse(send, route, JSON.parse(body)))
            return
        }
        if (route === "/events/occurrences") return send([], 200, { "X-Has-More": "false" })
        if (route.startsWith("/fixture-protected/")) {
            const name = route.split("/").at(-1)
            fixture.probes.set(name, () => send({ detail: name }, 401))
            return
        }
        if (route === "/tags/library") {
            const term = (url.searchParams.get("q") ?? "").toLowerCase()
            const matches = fixture.tags.filter(tag => tag.name.toLowerCase().includes(term))
            const offset = Number(url.searchParams.get("cursor") ?? 0)
            const hasMore = matches.length > offset + 30
            return send({ items: matches.slice(offset, offset + 30), has_more: hasMore, next_cursor: hasMore ? String(offset + 30) : null })
        }
        if (route === "/tags/lookup" || route === "/tags/") {
            let body = ""
            req.on("data", data => { body += data })
            req.on("end", () => {
                const input = JSON.parse(body)
                if (route === "/tags/lookup") {
                    if (fixture.tagLookupResponse) return fixture.tagLookupResponse(send, input.ids)
                    return send(fixture.tags.filter(tag => input.ids.includes(tag.id)))
                }
                const created = namedTag(34, input.name)
                // Simulate a committed write whose response arrives after the parent form closes.
                fixture.tags.push(created)
                fixture.creation = () => send(created, 201)
            })
            return
        }
        if (route.startsWith("/notes/")) {
            if (req.method === "PATCH") return send({ detail: "Note update rejected" }, 401)
            const item = note(fixture.owner)
            const request = { closed: false, release: () => send(item) }
            res.on("close", () => { request.closed = true })
            fixture.details.push(request)
            return
        }
        if (route === "/links/items") return send([{ id: id(1002), title: "Fixture link", type: "note" }])
        if (route.startsWith("/links/")) return send([])
        if (route.startsWith("/tags/")) {
            const tag = fixture.tags.find(tag => route === "/tags/" + tag.id)
            if (tag) return send({ ...tag, usage: { total: 0, by_collection: {} } })
        }
        return send({ detail: "Unknown fixture path" }, 404)
    }
    return fixture
}

function sessionBridge() {
    const name = "virtual:reliability-session-bridge"
    return {
        name: "reliability-session-bridge",
        enforce: "pre",
        resolveId(id) { if (id === name) return "\0" + name },
        load(id) {
            if (id !== "\0" + name) return
            return `
                import { useEffect } from "react"
                import { useUser } from "@/context/AuthContext"
                import { useTheme } from "@/context/ThemeContext"
                import { api } from "@/api/client"
                import i18n from "@/i18n/index.js"
                export function SessionBridge() {
                    const { refreshUser, logout } = useUser()
                    const { setTheme } = useTheme()
                    useEffect(() => { window.reliabilitySession = { refreshUser, logout, api, i18n, setTheme } }, [refreshUser, logout, setTheme])
                    return null
                }
            `
        },
        transform(source, id) {
            if (!id.replaceAll("\\", "/").endsWith("/src/main.jsx")) return
            return `import { SessionBridge } from "${name}"\n` + source
                .replace("<App />", "<App /><SessionBridge />")
                .replace("createRoot(document.getElementById('root')).render(",
                    "const fixtureRoot = createRoot(document.getElementById('root')); window.unmountReliabilityApp = () => fixtureRoot.unmount(); fixtureRoot.render(")
        },
    }
}

async function waitFor(check, label, timeout = 15_000) {
    const deadline = Date.now() + timeout
    let lastError
    while (Date.now() < deadline) {
        try {
            const result = await check()
            if (result) return result
        } catch (error) {
            lastError = error
        }
        await sleep(60)
    }
    throw new Error("Timed out waiting for " + label, { cause: lastError })
}

function openedInView(evaluate, dialog, title) {
    return waitFor(() => evaluate((dialog, title, mode) => {
        const modal = document.querySelector(dialog)
        return modal?.querySelector('[data-slot="dialog-title"]')?.textContent === title &&
            modal.querySelector(mode)?.getAttribute("aria-checked") === "true"
    }, dialog, title, itemViewSwitch), `${title} opens in View mode`)
}

test("Markdown editor round-trips existing formatting and inserts managed images in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 180_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64")
    const asset = { id: id(3101), title: "Library image", mime_type: "image/png" }
    const pdf = { id: id(3102), title: "PDF only", mime_type: "application/pdf" }
    const missing = id(3103)
    const original = [
        "# Existing heading", "", "__Bold__ and *italic* with <u>underlined</u>, ~~struck~~ and `inline` text.",
        "", "> Quote", "", "1. Ordered", "   - Nested", "", "- [x] Done", "", "---", "",
        "| Left | Right |", "| --- | --- |", "| A | B |", "", "```python", "print('hello')", "```", "",
        "[Safe link](https://example.test)", "", "![Missing][old]", "", `[old]: studydesk-file:${missing}`,
        "", "![External](https://example.test/image.png)",
    ].join("\n")
    const note = { id: id(3100), type: "note", title: "Image notes", content: original,
        tags: [], created_at: stamp, updated_at: stamp }
    const saved = []
    const uploaded = []
    const filePages = []
    fixture.libraryResponse = send => send({ items: [note], has_more: false })

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        const route = url.pathname.replace(/^\/fixture-api/, "")
        function send(payload, status = 200, headers = {}) {
            res.writeHead(status, { "Content-Type": "application/json", ...headers })
            res.end(JSON.stringify(payload))
        }
        if (route === "/files/" && req.method === "GET") {
            const cursor = url.searchParams.get("cursor")
            filePages.push(cursor)
            return cursor ? send([asset], 200, { "X-Has-More": "false" })
                : send([pdf], 200, { "X-Has-More": "true", "X-Next-Cursor": "2" })
        }
        if (route === "/files/" && req.method === "POST") {
            req.resume()
            const image = { ...asset, id: id(3110 + uploaded.length) }
            uploaded.push(image)
            return send(image, 201)
        }
        if (route.startsWith("/files/") && route.endsWith("/preview")) {
            if (route.includes(missing)) return send({}, 404)
            res.writeHead(200, { "Content-Type": "image/png" })
            return res.end(png)
        }
        if (route === `/notes/${note.id}`) {
            if (req.method !== "PATCH") return send(note)
            let body = ""
            req.on("data", chunk => { body += chunk })
            req.on("end", () => {
                const patch = JSON.parse(body)
                saved.push(patch)
                send(Object.assign(note, patch))
            })
            return
        }
        if (route === `/links/note/${note.id}`) {
            return send([asset, ...uploaded].filter(file => note.content.includes(file.id)).map(file => ({
                link_id: file.id, item_id: file.id, item_type: "file", title: file.title, manual: false, automatic: true,
            })))
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const editor = '#edit-note-content .mdxeditor-rich-text-editor [contenteditable="true"]'
        await ui.viewport(360, 700)
        await command("Page.navigate", { url: libraryUrl })
        await ui.click(note.title, "button")
        await openedInView(evaluate, ui.dialog, note.title)
        await ui.text("Image unavailable: Missing")
        assert.ok(await evaluate(dialog => {
            const viewer = document.querySelector(`${dialog} .note-markdown`)
            return ["h1", "strong", "em", "u", "del", "code", "pre", "blockquote", "ol ul", "hr", "table", "a", "input:checked:disabled"]
                .every(selector => viewer.querySelector(selector))
        }, ui.dialog))

        const toggle = () => evaluate(selector => document.querySelector(selector).click(), itemViewSwitch)
        await toggle()
        await waitFor(() => evaluate(editor => !!document.querySelector(editor)?.querySelector("h1"), editor), "formatted draft")
        const dialogWidth = (selector, width) => waitFor(() => evaluate((selector, width) => {
            const dialog = document.querySelector(selector)
            return dialog && Math.abs(dialog.getBoundingClientRect().width - width) < 1
        }, selector, width), `dialog width ${width}px`)
        await dialogWidth(ui.dialog, 328)
        await ui.viewport(800, 700)
        await dialogWidth(ui.dialog, 640)
        await ui.viewport(1280, 800)
        await dialogWidth(ui.dialog, 896)
        await ui.viewport(360, 700)

        for (const theme of ["light", "dark"]) {
            await evaluate(theme => window.reliabilitySession.setTheme(theme), theme)
            await waitFor(() => evaluate(theme => document.documentElement.classList.contains(theme), theme), `${theme} theme`)
            const colors = await evaluate(editor => {
                const probe = document.createElement("span")
                probe.style.backgroundColor = "var(--muted)"
                document.body.appendChild(probe)
                const muted = getComputedStyle(probe).backgroundColor
                probe.remove()
                const popup = getComputedStyle(document.querySelector(".mdxeditor-popup-container"))
                const text = getComputedStyle(document.querySelector(`${editor} p`)).color
                const toolbar = getComputedStyle(document.querySelector(".mdxeditor-toolbar")).backgroundColor
                const foreground = getComputedStyle(document.body).color
                return { text, foreground, toolbar, muted,
                    popupForeground: popup.getPropertyValue("--baseTextContrast"),
                    themeForeground: popup.getPropertyValue("--foreground"),
                }
            }, editor)
            assert.equal(colors.text, colors.foreground, `${theme} editor text`)
            assert.equal(colors.toolbar, colors.muted, `${theme} toolbar background`)
            assert.equal(colors.popupForeground, colors.themeForeground, `${theme} popup theme token`)
        }
        const buttons = ui.dialog + " button"
        assert.ok(await evaluate(() => {
            const toolbar = document.querySelector(".mdxeditor-toolbar")
            return toolbar.scrollWidth <= toolbar.clientWidth + 1
        }), "toolbar wraps without horizontal overflow")
        await ui.click("Source mode", buttons)
        await waitFor(() => evaluate(() => !!document.querySelector(".mdxeditor-source-editor .cm-content")), "source editor")
        assert.ok(await evaluate(() => getComputedStyle(document.querySelector(".cm-content")).color ===
            getComputedStyle(document.body).color), "dark Markdown source text")
        await ui.click("Rich text", buttons)
        await evaluate(() => { window.confirm = () => { throw new Error("Unchanged Markdown was dirty") } })
        await toggle()
        await openedInView(evaluate, ui.dialog, note.title)
        await toggle()
        await ui.viewport(800, 700)
        await ui.click("Insert image", buttons)
        await dialogWidth(`${ui.dialog}:has(input[type="file"])`, 640)
        await ui.viewport(360, 700)
        await ui.click("Load more files", buttons)
        await ui.text("Library image")
        assert.equal(await evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent.includes("PDF only"))), false)
        await ui.click("Library image", buttons)
        await waitFor(() => evaluate(editor => [...document.querySelectorAll(`${editor} img`)].some(img => img.naturalWidth === 1), editor), "picker image preview")
        await evaluate((editor, bytes) => {
            const area = document.querySelector(editor)
            area.focus()
            const clipboardData = new DataTransfer()
            clipboardData.items.add(new File([Uint8Array.from(bytes)], "Pasted.png", { type: "image/png" }))
            area.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
        }, editor, Array.from(png))
        await waitFor(() => evaluate(editor => [...document.querySelectorAll(`${editor} img`)].some(img => img.alt === "Pasted.png" && img.naturalWidth === 1), editor), "pasted image preview")
        await evaluate((editor, bytes) => {
            const area = document.querySelector(editor)
            const { x, y } = area.getBoundingClientRect()
            const dataTransfer = new DataTransfer()
            dataTransfer.items.add(new File([Uint8Array.from(bytes)], "Dropped.png", { type: "image/png" }))
            area.dispatchEvent(new DragEvent("drop", { dataTransfer, clientX: x + 8, clientY: y + 8, bubbles: true, cancelable: true }))
        }, editor, Array.from(png))
        await waitFor(() => evaluate(editor => [...document.querySelectorAll(`${editor} img`)].some(img => img.alt === "Dropped.png" && img.naturalWidth === 1), editor), "dropped image preview")
        await ui.click("Insert image", buttons)
        await waitFor(() => evaluate(bytes => {
            const upload = document.querySelector('[data-slot="dialog-content"] input[type="file"]')
            if (!upload) return false
            const files = new DataTransfer()
            files.items.add(new File([Uint8Array.from(bytes)], "Dialog.png", { type: "image/png" }))
            upload.files = files.files
            upload.dispatchEvent(new Event("change", { bubbles: true }))
            return true
        }, Array.from(png)), "picker upload control")
        await waitFor(() => evaluate(editor => [...document.querySelectorAll(`${editor} img`)].some(img => img.alt === "Dialog.png" && img.naturalWidth === 1), editor), "uploaded image preview")
        assert.equal(saved.length, 0)
        assert.deepEqual(filePages.slice(0, 2), [null, "2"])
        assert.equal(uploaded.length, 3)
        await ui.click("Save changes", buttons)
        await waitFor(() => saved.length === 1, "Markdown save")
        for (const id of [missing, asset.id, ...uploaded.map(file => file.id)]) assert.ok(saved[0].content.includes(`studydesk-file:${id}`))
        assert.match(saved[0].content, /<u>underlined<\/u>/)
        assert.doesNotMatch(saved[0].content, /blob:|data:image/)
        assert.equal(await evaluate(() => performance.getEntriesByType("resource").some(entry => entry.name.startsWith("https://example.test/"))), false)
    })
})

test("Long notes keep the toolbar in view and editable table controls aligned in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 120_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const columns = Array.from({ length: 12 }, (_, index) => `Column ${index + 1}`)
    const tableRow = cells => `| ${cells.join(" | ")} |`
    const note = {
        id: id(3120), type: "note", title: "Long layout note", tags: [], created_at: stamp, updated_at: stamp,
        content: [
            "# Scroll example", "", "| Short header | Notes |", "| --- | --- |",
            "| First entry | This long cell wraps onto several lines on a phone. It makes the row taller than the rows on either side. |",
            "| Second entry | Short cell |", "",
            tableRow(columns), tableRow(columns.map(() => "---")), tableRow(columns.map(() => "A cell")), "",
            ...Array.from({ length: 35 }, (_, index) => `Paragraph ${index + 1} of the long note.\n`),
        ].join("\n"),
    }
    fixture.libraryResponse = send => send({ items: [note], has_more: false })
    fixture.shortcutResponse = (send, route) => {
        if (route !== `/notes/${note.id}`) return false
        send(note)
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const editor = '#edit-note-content .mdxeditor-rich-text-editor [contenteditable="true"]'
        await ui.viewport(390, 650)
        await command("Page.navigate", { url: libraryUrl })
        await ui.click(note.title, "button")
        await openedInView(evaluate, ui.dialog, note.title)
        await evaluate(selector => document.querySelector(selector).click(), itemViewSwitch)
        await waitFor(() => evaluate(editor => document.querySelectorAll(`${editor} table`).length === 2, editor), "editable tables")

        function scrollPositions() {
            const toolbar = document.querySelector(".mdxeditor-toolbar")
            const pane = toolbar.closest(".overflow-y-auto")
            const dialog = pane.closest('[data-slot="dialog-content"]')
            const top = node => node.getBoundingClientRect().top
            return {
                toolbar: top(toolbar), pane: top(pane), scrollTop: pane.scrollTop,
                header: top(dialog.querySelector('[data-slot="dialog-header"]')),
                footer: top(dialog.querySelector('[data-slot="dialog-footer"]')),
            }
        }

        const before = await evaluate(scrollPositions)
        await evaluate(() => { document.querySelector(".mdxeditor-toolbar").closest(".overflow-y-auto").scrollTop = 500 })
        const after = await evaluate(scrollPositions)
        assert.ok(after.scrollTop >= 500, "scrolled within the long note")
        assert.ok(Math.abs(after.toolbar - after.pane) < 1, "toolbar stays at the top of the scroll pane")
        assert.ok(Math.abs(after.header - before.header) < 1, "modal header stays in place")
        assert.ok(Math.abs(after.footer - before.footer) < 1, "modal footer stays in place")
        assert.ok(after.toolbar > after.header && after.toolbar < after.footer)

        const geometry = await evaluate(editor => {
            const [table, wideTable] = document.querySelectorAll(`${editor} table`)
            const menus = Array.from(table.querySelectorAll('tbody button[title="Row menu"]'), button => {
                const menu = button.getBoundingClientRect()
                const row = button.closest("tr").getBoundingClientRect()
                return { x: menu.left + menu.width / 2, yOffset: menu.top + menu.height / 2 - (row.top + row.height / 2) }
            })
            const columnCell = table.querySelector("tbody th[rowspan]")
            const rowCell = table.querySelector("tfoot th[colspan]")
            const column = columnCell.querySelector("button").getBoundingClientRect()
            const row = rowCell.querySelector("button").getBoundingClientRect()
            return {
                menus,
                // Compare the hit areas to the space inside the collapsed table borders.
                columnHeightGap: columnCell.clientHeight - column.height,
                rowWidthGap: rowCell.clientWidth - row.width,
                wideTableOverflows: wideTable.parentElement.scrollWidth > wideTable.parentElement.clientWidth,
                dialogOverflows: table.closest('[data-slot="dialog-content"]').scrollWidth >
                    table.closest('[data-slot="dialog-content"]').clientWidth + 1,
            }
        }, editor)
        assert.equal(geometry.menus.length, 3)
        assert.ok(geometry.menus.every(menu => Math.abs(menu.x - geometry.menus[0].x) < 1), "row menus share the same horizontal center")
        assert.ok(geometry.menus.every(menu => Math.abs(menu.yOffset) < 1), "row menus are centered in their own rows")
        assert.ok(Math.abs(geometry.columnHeightGap) < 1, "add-column control fills the row-spanning cell")
        assert.ok(Math.abs(geometry.rowWidthGap) < 1, "add-row control fills the column-spanning cell")
        assert.ok(geometry.wideTableOverflows && !geometry.dialogOverflows, "wide tables scroll inside the editor")

        await evaluate(editor => document.querySelector(`${editor} table tbody th[rowspan] button`).click(), editor)
        await waitFor(() => evaluate(editor => document.querySelector(`${editor} table colgroup`).children.length === 5, editor), "column added")
        await evaluate(editor => document.querySelector(`${editor} table tfoot th[colspan] button`).click(), editor)
        await waitFor(() => evaluate(editor => document.querySelector(`${editor} table tbody`).rows.length === 4, editor), "row added")
    })
})

async function openChrome(profile) {
    const child = spawn(executable, [
        "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
        "--disable-gpu", "--disable-background-networking", "--disable-component-update",
        "--no-first-run", "--no-default-browser-check", "--window-size=1000,800",
        "--user-data-dir=" + profile, "about:blank",
    ], { stdio: "ignore", windowsHide: true })
    let launchError
    child.on("error", error => { launchError = error })
    let socket
    async function close() {
        socket?.close()
        if (child.pid && child.exitCode === null && child.signalCode === null) {
            const exited = once(child, "exit")
            child.kill()
            await Promise.race([exited, sleep(1500)])
        }
    }
    try {
        const port = await waitFor(async () => {
            if (launchError) throw launchError
            return (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]
        }, "browser debugging port")
        const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()
        socket = new WebSocket(pages.find(page => page.type === "page").webSocketDebuggerUrl)
        await once(socket, "open")
        const pending = new Map()
        let sequence = 0
        socket.addEventListener("message", event => {
            const { result, error, id } = JSON.parse(event.data)
            const request = pending.get(id)
            if (!request) return
            pending.delete(id)
            if (error) request.reject(new Error(error.message))
            else request.resolve(result)
        })
        socket.addEventListener("close", () => {
            for (const request of pending.values()) request.reject(new Error("Chromium disconnected"))
            pending.clear()
        })
        const command = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++sequence
            pending.set(id, { resolve, reject })
            socket.send(JSON.stringify({ id, method, params }))
        })
        async function evaluate(fn, ...args) {
            const expression = `(${fn})(...${JSON.stringify(args)})`
            const result = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description)
            return result.result.value
        }
        return { command, evaluate, close }
    } catch (error) {
        await close()
        throw error
    }
}

async function withReliabilityBrowser(middleware, run, browserLanguage = "en-US") {
    const profile = await mkdtemp(path.join(os.tmpdir(), "studydesk-reliability-chrome-"))
    // Reuse Vite dependencies across disposable profiles in this test process.
    dependencyCache ??= mkdtemp(path.join(os.tmpdir(), "studydesk-browser-cache-"))
    const define = { "import.meta.env.VITE_API_URL": JSON.stringify("/fixture-api") }
    const useBuild = process.env.STUDYDESK_TEST_BUILD === "1"
    const script = `Object.defineProperty(navigator, "language", { get: () => ${JSON.stringify(browserLanguage)} });
        addEventListener("error", event => { window.fixturePageError = event.message });`
    const server = useBuild ? await startBuiltFixture(define, middleware, script) : await createServer({
        cacheDir: await dependencyCache,
        define,
        plugins: [sessionBridge(), {
            name: "reliability-fixture-api",
            configureServer(vite) { vite.middlewares.use(middleware) },
            transformIndexHtml() {
                // Keep fixture text assertions independent of the host browser locale.
                return [{ tag: "script", injectTo: "head-prepend", children: script }]
            },
        }],
        server: { host: "127.0.0.1", port: 0, ws: false, watch: null },
    })
    let browser
    try {
        if (!useBuild) await server.listen()
        browser = await openChrome(profile)
        const libraryUrl = "http://127.0.0.1:" + server.httpServer.address().port + "/library"
        await run(browser, libraryUrl, profile)
    } catch (error) {
        const detail = await browser?.evaluate(() => window.fixturePageError).catch(() => undefined)
        if (detail) throw new Error(`${error.message}. Browser error: ${detail}`, { cause: error })
        if (useBuild) {
            const visible = await browser?.evaluate(() => (document.querySelector('[data-slot="dialog-content"]') ?? document.body).innerText.slice(0, 400)).catch(() => undefined)
            if (visible) throw new Error(`${error.message}. Fixture text: ${visible}`, { cause: error })
        }
        throw error
    } finally {
        await browser?.close()
        await server.close()
        const resolved = await realpath(profile)
        const temporaryRoot = await realpath(os.tmpdir())
        if (path.dirname(resolved) === temporaryRoot && path.basename(resolved).startsWith("studydesk-reliability-chrome-")) {
            await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
        }
    }
}

async function startBuiltFixture(define, middleware, script) {
    // Building once avoids a cold dependency scan for each browser fixture and tests lazy chunks.
    const outDir = path.join(await dependencyCache, "fixture-dist")
    fixtureBuild ??= build({ define, plugins: [sessionBridge()], build: { outDir, emptyOutDir: false, reportCompressedSize: false }, logLevel: "warn" })
    await fixtureBuild
    const shell = (await readFile(path.join(outDir, "index.html"), "utf8")).replace("<head>", `<head><script>${script}</script>`)
    return preview({
        build: { outDir }, preview: { host: "127.0.0.1", port: 0 },
        plugins: [{
            name: "reliability-fixture-preview",
            configurePreviewServer(server) {
                server.middlewares.use(middleware)
                server.middlewares.use((req, res, next) => {
                    if (!req.headers.accept?.includes("text/html")) return next()
                    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
                    res.end(shell)
                })
            },
        }],
    })
}

test("Language controls preserve an unfinished sign-in and persist across auth routes in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 120_000,
}, async () => {
    const fixture = makeFixture()
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const { click, viewport } = dashboardActions(browser)
        await viewport(1100)
        await command("Page.navigate", { url: new URL("/login", libraryUrl).href })
        await waitFor(() => evaluate(() => !!document.getElementById("login-username")
            && document.documentElement.lang === "cs"), "Czech login form on first visit", 60_000)
        await viewport(390)
        await click("Přihlásit se", 'form button[type="submit"]')
        await waitFor(() => evaluate(() => document.getElementById("login-username-error")?.textContent.includes("alespoň 3 znaky")), "Czech validation")
        await evaluate(() => {
            const input = document.getElementById("login-username")
            window.originalUsername = input
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "unfinished")
            input.dispatchEvent(new Event("input", { bubbles: true }))
        })
        await click("Jazyk", 'button[aria-label="Jazyk"]')
        await click("English", '[role="menuitemradio"]')
        await waitFor(() => evaluate(() => document.documentElement.lang === "en"
            && !!document.querySelector('button[aria-label="Language"]')), "English controls")
        await waitFor(() => evaluate(() => document.getElementById("login-password-error")?.textContent.includes("at least 8 characters")), "English replaces displayed validation")
        assert.equal(await evaluate(() => {
            const input = document.getElementById("login-username")
            return input === window.originalUsername && input.value === "unfinished"
        }), true)
        await command("Page.reload")
        await waitFor(() => evaluate(() => document.documentElement.lang === "en"
            && !!document.querySelector('button[aria-label="Language"]')), "English after reload")
        await command("Page.navigate", { url: new URL("/register", libraryUrl).href })
        await waitFor(() => evaluate(() => document.getElementById("register-username")
            && !!document.querySelector('button[aria-label="Language"]')), "English on registration")
        await click("Language", 'button[aria-label="Language"]')
        await click("Čeština", '[role="menuitemradio"]')
        await waitFor(() => evaluate(() => document.documentElement.lang === "cs"), "Czech restored")

        fixture.authStatus = 200
        await command("Page.navigate", { url: libraryUrl + "?q=alice&sort=title&order=asc" })
        await waitFor(() => evaluate(() => !!document.querySelector('[role="table"][aria-label="Položky knihovny"]')), "Czech Library")
        const search = await evaluate(() => location.search)
        await click("Vybrat poznámku alice note", '[role="checkbox"]')
        const verifyHeader = async (groupLabel, themeLabel, themes) => {
            for (const [theme, className] of themes) {
                await click(themeLabel, "header button")
                await click(theme, '[role="menuitem"]')
                await waitFor(() => evaluate(name => document.documentElement.classList.contains(name) &&
                    !document.querySelector('[role="menuitem"]')?.getClientRects().length, className), theme)
                for (const width of [320, 1280]) {
                    await viewport(width)
                    await waitFor(() => evaluate((label, width) => {
                        const group = [...document.querySelectorAll(`header [aria-label="${label}"]`)]
                            .find(element => element.getClientRects().length > 0)
                        const box = group?.getBoundingClientRect()
                        return innerWidth === width && box && box.left >= 0 && box.right <= width &&
                            document.documentElement.scrollWidth <= width
                    }, groupLabel, width), `${groupLabel} fits at ${width}px in the ${className} theme`)
                }
            }
        }
        await verifyHeader("Vzhled", "Změnit motiv", [["Světlý", "light"], ["Tmavý", "dark"]])
        await viewport(390)
        await click("Jazyk", 'header button[aria-label="Jazyk"]')
        await click("English", '[role="menuitemradio"]')
        await waitFor(() => evaluate(() => {
            const selection = document.querySelector('[aria-label="Select Note alice note"]')
            return document.documentElement.lang === "en" && selection?.getAttribute("aria-checked") === "true"
        }), "Library selection survives the language switch")
        assert.equal(await evaluate(() => location.search), search)
        await verifyHeader("Appearance", "Toggle theme", [["Light", "light"], ["Dark", "dark"]])
    }, "cs-CZ")
})

test("Login and registration display errors below fields in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 120_000,
}, async () => {
    const fixture = makeFixture()
    fixture.loginStatus = 401
    fixture.shortcutResponse = (send, route) => {
        if (route !== "/auth/register") return false
        send({ detail: "Email already in use" }, 409)
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const { click, viewport } = dashboardActions(browser)
        const submit = title => click(title, 'form button[type="submit"]')

        for (const [page, title, values, failure] of [
            ["login", "Login", { username: "student", password: "fixture-password" }, "Wrong password or username"],
            ["register", "Register", { username: "student", email: "student@example.com", password: "fixture-password" }, "Email already in use"],
        ]) {
            await viewport(1100)
            await command("Page.navigate", { url: new URL("/" + page, libraryUrl).href })
            await waitFor(() => evaluate(id => !!document.getElementById(id) && document.documentElement.lang === "en", page + "-username"), `${title} form ready`, 60_000)
            await submit(title)
            const fields = Object.keys(values).map(name => page + "-" + name)

            for (const width of [1100, 390]) {
                await viewport(width)
                await waitFor(() => evaluate(ids => ids.every(id => {
                    const input = document.getElementById(id)
                    const errorId = input?.getAttribute("aria-describedby")
                    const error = errorId && document.getElementById(errorId)
                    if (!error?.textContent || error.getAttribute("role") !== "alert" ||
                        input.getAttribute("aria-invalid") !== "true") return false
                    const group = input.closest('[data-slot="input-group"]').getBoundingClientRect()
                    const message = error.getBoundingClientRect()
                    return message.top >= group.bottom && Math.abs(message.left - group.left) <= 1 &&
                        message.right <= group.right + 1
                }), fields), `${title} field errors below inputs at ${width}px`)
            }
            assert.equal(fixture.requests.filter(({ route }) => route === "/auth/" + page).length, 0)

            for (const [name, value] of Object.entries(values)) {
                await evaluate((id, value) => {
                    const input = document.getElementById(id)
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value)
                    input.dispatchEvent(new Event("input", { bubbles: true }))
                }, page + "-" + name, value)
            }
            await submit(title)
            await waitFor(() => evaluate((id, failure) => {
                const password = document.getElementById(id)
                const form = password?.form
                const alerts = form?.querySelectorAll('[role="alert"]')
                return alerts?.length === 1 && alerts[0].textContent === failure &&
                    alerts[0].getBoundingClientRect().top >= password.getBoundingClientRect().bottom &&
                    !document.querySelector('[data-slot="toast"]')
            }, page + "-password", failure), `${title} submission error below fields`)
        }
    })
})

test("Library sorting syncs headers and menus and restarts the item cursor in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const reads = []
    const tagReads = []
    const tags = [id(1), id(2)]
    const collections = ["notes", "forms"]
    const query = new URLSearchParams({
        q: "Twin", match: "all", sort: "tags", order: "desc",
    })
    collections.forEach(collection => query.append("collections", collection))
    tags.forEach(tag => query.append("tags", tag))
    fixture.libraryResponse = (send, { searchParams }) => {
        const sort = searchParams.get("sort")
        const order = searchParams.get("order")
        const cursor = searchParams.get("cursor")
        const next = `${sort}-${order}-page-2`
        reads.push(searchParams)
        if (cursor && cursor !== next) return send({ detail: "Invalid cursor" }, 422)
        return send({
            items: Array.from({ length: cursor ? 2 : 30 }, (_, index) => ({
                id: id(700 + index + (cursor ? 30 : 0)),
                type: index % 2 ? "note" : "form",
                title: `Twin ${sort} ${order} page ${cursor ? 2 : 1} row ${index}`,
                tags, created_at: stamp, updated_at: stamp,
            })),
            has_more: !cursor,
            next_cursor: cursor ? null : next,
        })
    }
    fixture.shortcutResponse = (_send, route, { searchParams }) => {
        if (route === "/tags/library") tagReads.push(searchParams)
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const header = label => `button[aria-label="Sort by ${label.toLowerCase()}"]`
        const sortLabels = { tags: "Tags", title: "Title", created_at: "Created at", updated_at: "Updated at" }
        const key = async (name, code) => {
            const event = { key: name, code: name, windowsVirtualKeyCode: code }
            await command("Input.dispatchKeyEvent", { ...event, type: "keyDown", ...(name === "Enter" ? { text: "\r" } : {}) })
            await command("Input.dispatchKeyEvent", { ...event, type: "keyUp" })
        }
        const checkSort = async (sort, order, from) => {
            await ui.text(`Twin ${sort} ${order} page 1 row 0`)
            assert.deepEqual(reads.slice(from).map(params => [
                params.get("sort"), params.get("order"), params.get("cursor"),
            ]), [[sort, order, null]])
            const { search, headings, scrollTop } = await evaluate(() => ({
                search: location.search,
                headings: [...document.querySelectorAll("[role=columnheader][aria-sort]")]
                    .map(heading => [heading.textContent, heading.getAttribute("aria-sort")]),
                scrollTop: document.querySelector("[role=rowgroup]").scrollTop,
            }))
            const actual = new URLSearchParams(search)
            for (const name of ["q", "collections", "tags", "match"]) {
                assert.deepEqual(actual.getAll(name), query.getAll(name))
                assert.deepEqual(reads.at(-1).getAll(name), query.getAll(name))
            }
            assert.equal(actual.get("sort"), sort)
            assert.equal(actual.get("order"), order)
            assert.deepEqual(headings, [[sortLabels[sort], order === "asc" ? "ascending" : "descending"]])
            assert.equal(scrollTop, 0)
            await ui.text("0 selected · 30 loaded")
        }
        const scrollToNextPage = () => evaluate(() => {
            const scroll = document.querySelector("[role=rowgroup]")
            scroll.scrollTop = scroll.scrollHeight
        })
        const checkDateHeaderVisibility = async (width, expected) => {
            await ui.viewport(width)
            assert.deepEqual(await evaluate((...selectors) =>
                selectors.map(selector => document.querySelector(selector).getClientRects().length > 0),
            header("Created at"), header("Updated at")), expected)
        }
        const menu = async (label, checked, select, absent) => {
            const submenu = '[data-slot="dropdown-menu-sub-trigger"]'
            const radios = '[data-slot="dropdown-menu-sub-content"][data-open] [role=menuitemradio]'
            await ui.click("Filters", "button")
            await waitFor(() => evaluate((selector, label) => {
                const trigger = [...document.querySelectorAll(selector)].find(node => node.textContent.trim() === label)
                if (!trigger) return false
                trigger.focus()
                return true
            }, submenu, label), label)
            await key("ArrowRight", 39)
            await waitFor(() => evaluate((selector, expected) =>
                [...document.querySelectorAll(selector)].some(node => node.textContent.trim() === expected &&
                    node.getAttribute("aria-checked") === "true"), radios, checked), checked + " is checked")
            if (absent) {
                assert.equal(await evaluate((selector, label) =>
                    [...document.querySelectorAll(selector)].some(node => node.textContent.trim() === label), radios, absent), false)
            }
            if (select) await ui.click(select, radios)
            for (let attempt = 0; attempt < 2; attempt++) {
                if (await evaluate(() => document.querySelector('button[aria-label="Filters"]').getAttribute("aria-expanded") !== "true")) break
                await key("Escape", 27)
            }
            await waitFor(() => evaluate(() =>
                document.querySelector('button[aria-label="Filters"]').getAttribute("aria-expanded") !== "true"), "menu closed")
        }

        await ui.viewport(1100)
        await command("Page.navigate", { url: libraryUrl + "?" + query })
        await waitFor(() => evaluate(() => !!document.querySelector('[role="table"]')), "Library table ready", 60_000)
        await checkSort("tags", "desc", 0)
        await checkDateHeaderVisibility(400, [false, false])
        await checkDateHeaderVisibility(800, [true, false])
        await checkDateHeaderVisibility(1100, [true, true])
        await menu("Sort by", "Tags")
        await menu("Sort order", "Descending")

        await ui.click("Select all loaded items", "[role=checkbox]")
        await ui.text("30 selected · 30 loaded")
        await scrollToNextPage()
        await ui.text("Twin tags desc page 2 row 0")
        await ui.text("32 selected · 32 loaded")
        assert.equal(reads.at(-1).get("cursor"), "tags-desc-page-2")

        let from = reads.length
        await evaluate(selector => document.querySelector(selector).focus(), header("tags"))
        await key("Enter", 13)
        await checkSort("tags", "asc", from)
        await scrollToNextPage()
        await ui.text("Twin tags asc page 2 row 0")
        await ui.text("0 selected · 32 loaded")
        assert.equal(reads.at(-1).get("cursor"), "tags-asc-page-2")

        from = reads.length
        await ui.click("Sort by title", "button")
        await checkSort("title", "asc", from)
        from = reads.length
        await ui.click("Sort by title", "button")
        await checkSort("title", "desc", from)
        from = reads.length
        await menu("Sort order", "Descending", "Ascending")
        await checkSort("title", "asc", from)
        from = reads.length
        await ui.click("Sort by created at", "button")
        await checkSort("created_at", "asc", from)
        await ui.click("Select all loaded items", "[role=checkbox]")
        await scrollToNextPage()
        await ui.text("Twin created_at asc page 2 row 0")
        await ui.text("32 selected · 32 loaded")
        assert.equal(reads.at(-1).get("cursor"), "created_at-asc-page-2")
        from = reads.length
        await ui.click("Sort by created at", "button")
        await checkSort("created_at", "desc", from)
        await menu("Sort by", "Created at")
        from = reads.length
        await ui.click("Sort by updated at", "button")
        await checkSort("updated_at", "asc", from)
        from = reads.length
        await ui.click("Sort by updated at", "button")
        await checkSort("updated_at", "desc", from)
        from = reads.length
        await menu("Sort order", "Descending", "Ascending")
        await checkSort("updated_at", "asc", from)
        from = reads.length
        await menu("Sort by", "Updated at", "Tags")
        await checkSort("tags", "asc", from)

        await ui.click("Show tags", "[role=switch]")
        await ui.text("All tags loaded")
        assert.equal(tagReads.at(-1).get("sort"), "updated_at")
        assert.equal(await evaluate(() => new URLSearchParams(location.search).get("sort")), "tags")
        await menu("Sort by", "Updated at", undefined, "Tags")
        from = reads.length
        await ui.click("Show tags", "[role=switch]")
        await checkSort("tags", "asc", from)
    })
})

test("Dashboard centers empty and load-error messages in Chrome", {
    skip: !executable, timeout: 45_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    let fail = true
    fixture.containerResponse = (_res, send) => fail
        ? send({ detail: "Fixture failure" }, 503)
        : send({ items: [], layout_versions: layoutVersions })

    await withReliabilityBrowser(fixture.middleware, async ({ command, evaluate }, libraryUrl) => {
        const checkCentered = (selector, group) => waitFor(() => evaluate((selector, group) => {
            const message = document.querySelector(selector)
            if (!message) return false
            const { left, right, top, bottom } = message.closest(".dashboard-scroll-body").getBoundingClientRect()
            const card = message.parentElement
            const frame = (group ? message : card).getBoundingClientRect()
            const first = group ? card.firstElementChild.getBoundingClientRect() : frame
            const last = group ? card.lastElementChild.getBoundingClientRect() : frame
            return Math.abs(frame.left + frame.right - left - right) <= 4
                && Math.abs(first.top + last.bottom - top - bottom) <= 4
        }, selector, group), "centered Dashboard message " + selector)

        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await checkCentered("[data-dashboard-scroll] [role=alert]", false)
        fail = false
        await evaluate(() => [...document.querySelectorAll("[data-dashboard-scroll] button")]
            .find(button => button.textContent === "Retry").click())
        await checkCentered("[data-dashboard-scroll] h2", true)
    })
})

test("Dashboard uses saved layouts and isolates pending snapshots across sessions in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 60_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const tile = (number, title, type, view, desktop, tablet, mobile) => ({
        id: id(number), title, type, view, layout: { desktop, tablet, mobile },
    })
    const rect = (x, y, w, h) => ({ x, y, w, h })
    const items = [
        tile(51, "Alice table", "note", "table", rect(0, 3, 3, 3), rect(1, 0, 3, 3), rect(0, 8, 2, 3)),
        tile(52, "Alice single", "file", "single", rect(5, 0, 1, 1), rect(0, 8, 2, 1), rect(1, 0, 1, 1)),
        tile(53, "Alice catalog", "form", "catalog", rect(6, 2900, 3, 100), rect(0, 2900, 2, 100), rect(0, 2900, 2, 100)),
        tile(54, "Alice calendar", "event", "calendar", rect(4, 3, 4, 4), rect(0, 3, 4, 4), rect(0, 12, 2, 4)),
    ]
    let status = "hold"
    let held
    fixture.containerResponse = (res, send) => {
        const snapshot = { items: fixture.owner === "alice" ? items : [], layout_versions: layoutVersions }
        if (status === "hold") {
            held = { closed: false, release: () => send(snapshot) }
            res.once("close", () => { held.closed = true })
            return
        }
        if (status === "error") return send({ detail: "Fixture failure" }, 503)
        return send(snapshot)
    }

    await withReliabilityBrowser(fixture.middleware, async ({ command, evaluate }, libraryUrl) => {
        const url = new URL("/", libraryUrl).href
        const viewport = width => command("Emulation.setDeviceMetricsOverride", {
            width, height: 800, deviceScaleFactor: 1, mobile: false,
        })
        const check = (selector, label) => waitFor(() => evaluate(selector => !!document.querySelector(selector), selector), label)
        const containerRequests = () => fixture.requests.filter(request => request.route === "/containers/")
        const retry = () => evaluate(() => [...document.querySelectorAll("[data-dashboard-scroll] button")]
            .find(button => button.textContent === "Retry").click())
        await viewport(1250)
        await command("Page.navigate", { url })
        await check('[aria-label="Loading Dashboard"]', "Dashboard loading state")
        await waitFor(() => held, "initial held snapshot")
        held.release()
        status = "ready"

        async function verifyPositions(breakpoint) {
            const result = await waitFor(() => evaluate((point, ids) => {
                const wrapper = document.querySelector("[data-dashboard-grid]")
                const grid = wrapper?.firstElementChild
                if (wrapper?.dataset.breakpoint !== point || !grid) return
                const bounds = grid.getBoundingClientRect()
                const tiles = ids.map(id => {
                    const item = grid.querySelector('[data-container-id="' + id + '"]')
                    const rect = item.getBoundingClientRect()
                    return { x: Math.round(rect.left - bounds.left), y: Math.round(rect.top - bounds.top),
                        width: Math.round(rect.width), height: Math.round(rect.height) }
                })
                // React Grid Layout settles rounded pixel positions after its first render.
                if (!grid.querySelector(".react-grid-item.cssTransforms")) return
                return {
                    width: bounds.width, height: bounds.height, tiles,
                    singleEmpty: !!grid.querySelector('[data-single-state="empty"]'),
                    handles: grid.querySelectorAll(".react-resizable-handle,.react-draggable").length,
                    shellClipped: document.documentElement.scrollHeight === window.innerHeight,
                }
            }, breakpoint, items.map(item => item.id)), breakpoint + " grid geometry")
            const columns = { desktop: 12, tablet: 6, mobile: 2 }[breakpoint]
            const column = (result.width - 12 * (columns - 1)) / columns
            for (const [index, item] of items.entries()) {
                const { x, y, w, h } = item.layout[breakpoint]
                const measured = result.tiles[index]
                assert.ok(Math.abs(measured.x - x * (column + 12)) <= 1)
                assert.equal(measured.y, y * 100)
                assert.ok(Math.abs(measured.width - (w * (column + 12) - 12)) <= 1,
                    breakpoint + " " + item.title + " width for a " + result.width + "px grid: " + measured.width)
                assert.equal(measured.height, h * 100 - 12)
            }
            assert.equal(result.height, 299_988)
            assert.equal(result.handles, 0)
            assert.equal(result.shellClipped, true)
            assert.equal(result.singleEmpty, true)
        }

        await verifyPositions("desktop")
        await evaluate(() => { document.querySelector("[data-dashboard-grid]").style.width = "800px" })
        await verifyPositions("tablet")
        await viewport(390)
        await evaluate(() => { document.querySelector("[data-dashboard-grid]").style.width = "" })
        await verifyPositions("mobile")
        await viewport(1250)
        await verifyPositions("desktop")
        assert.equal(containerRequests().length, 1)

        const tilePoint = await evaluate(id => {
            const rect = document.querySelector('[data-container-id="' + id + '"]').getBoundingClientRect()
            return { x: rect.left + 10, y: rect.top + 10 }
        }, items[1].id)
        await command("Input.dispatchMouseEvent", { type: "mousePressed", ...tilePoint, button: "left", clickCount: 1 })
        const movedPoint = { x: tilePoint.x + 150, y: tilePoint.y + 120 }
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...movedPoint, buttons: 1 })
        await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...movedPoint, button: "left" })
        await verifyPositions("desktop")

        const dark = await evaluate(() => getComputedStyle(document.querySelector("[data-dashboard-grid] article")).backgroundColor)
        await evaluate(() => [...document.querySelectorAll("header button")]
            .find(button => button.getClientRects().length && button.textContent === "Toggle theme").click())
        await waitFor(() => evaluate(() => {
            const light = [...document.querySelectorAll("[role=menuitem]")].find(item => item.textContent === "Light")
            return light ? (light.click(), true) : false
        }), "light theme option")
        await waitFor(() => evaluate(() => document.documentElement.classList.contains("light")), "light theme")
        assert.notEqual(await evaluate(() =>
            getComputedStyle(document.querySelector("[data-dashboard-grid] article")).backgroundColor), dark)

        const scroll = await evaluate(() => {
            const area = document.querySelector("[data-dashboard-scroll]")
            area.scrollTop = area.scrollHeight
            return [area.scrollTop, !!document.querySelector("header").getClientRects().length]
        })
        assert.ok(scroll[0] > 290_000)
        assert.equal(scroll[1], true)

        fixture.owner = "bob"
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "verified")
        await waitFor(() => evaluate(() => document.querySelector("[data-dashboard-scroll]")
            ?.textContent.includes("Add your first container")), "second owner's empty Dashboard")
        assert.equal(await evaluate(() => document.querySelector("[data-dashboard-grid]") === null), true)

        fixture.owner = "alice"
        status = "error"
        // A fresh mount has no Dashboard data. Verify the error and manual retry path.
        await command("Page.navigate", { url })
        await waitFor(() => evaluate(() => document.querySelector("[data-dashboard-scroll] [role=alert]")
            ?.textContent.includes("Could not load")), "Dashboard error")
        status = "hold"
        held = undefined
        await retry()
        const pending = await waitFor(() => held, "retry snapshot")
        status = "ready"
        fixture.owner = "bob"
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "verified")
        await waitFor(() => pending.closed, "aborted previous owner's request")
        pending.release()
        await waitFor(() => evaluate(() => document.querySelector("[data-dashboard-scroll]")
            ?.textContent.includes("Add your first container")), "new owner's empty Dashboard")
        assert.equal(await evaluate(() => document.querySelector("[data-dashboard-scroll]").textContent.includes("Alice")), false)
        assert.equal(containerRequests().at(-1).owner, "bob")
        assert.ok(containerRequests().every(request => request.method === "GET"))

        await evaluate(() => window.reliabilitySession.logout())
        await waitFor(() => evaluate(() => location.pathname === "/login"), "logout redirects from Dashboard")
        const count = containerRequests().length
        await command("Page.navigate", { url })
        await waitFor(() => evaluate(() => location.pathname === "/login" && !!document.querySelector("form")),
            "unauthenticated Dashboard redirects to login")
        assert.equal(containerRequests().length, count)
    })
})

const gridRect = (x, y, w = 1, h = 1) => ({ x, y, w, h })

function dashboardItem(number, title, view, desktop, tablet, mobile, type = "note") {
    return { id: id(number), title, view, type, layout: { desktop, tablet, mobile },
        filter_tags: [], filter_match: null, filter_query: "", sort: "updated_at", order: "desc", item_id: null }
}

function editableDashboardFixture(items) {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const snapshot = { items: structuredClone(items), layout_versions: { ...layoutVersions } }
    const writes = []
    let revision = 16
    let nextId = 95
    const rotateVersions = points => {
        for (const point of points) snapshot.layout_versions[point] = (++revision).toString(16).padStart(64, "0")
    }
    fixture.containerResponse = (res, send, req, route) => {
        const containerId = route.split("/").at(-1)
        const item = snapshot.items.find(item => item.id === containerId)
        if (req.method === "GET") {
            if (route === "/containers/" && fixture.snapshotError) return send({ detail: "Readback unavailable." }, 503)
            if (route === "/containers/") return send(fixture.owner === "alice" ? snapshot
                : { items: fixture.otherItems ?? [], layout_versions: layoutVersions })
            if (fixture.settingsReadError) return send({ detail: "Settings readback unavailable." }, 503)
            return item ? send(item) : send({ detail: "Container not found." }, 404)
        }
        let body = ""
        req.on("data", part => { body += part })
        req.on("end", () => {
            const input = JSON.parse(body || "null")
            writes.push({ method: req.method, route, input })
            if (route === "/containers/layout") {
                if (fixture.layoutWrite) return fixture.layoutWrite(res, send, input)
                applyLayout(input)
                return send(snapshot)
            }
            if (req.method === "POST") {
                if (Object.keys(layoutVersions).some(point => input.expected_versions?.[point] !== snapshot.layout_versions[point])) {
                    return send({ detail: { code: "layout_stale", message: "The dashboard layout changed." } }, 409)
                }
                const { desktop, tablet, mobile } = input.layout
                const next = dashboardItem(nextId++, input.title, input.view, desktop, tablet, mobile, input.type)
                next.filter_tags = input.filter_tags ?? []
                next.filter_match = input.filter_match ?? (next.filter_tags.length ? "any" : null)
                snapshot.items.push(next)
                rotateVersions(Object.keys(layoutVersions))
                if (fixture.addWrite) return fixture.addWrite(res, send, next)
                return send(next, 201)
            }
            if (req.method === "DELETE") {
                snapshot.items = snapshot.items.filter(item => item.id !== containerId)
                rotateVersions(Object.keys(layoutVersions))
                return send({ deleted: 1 })
            }
            if (fixture.settingsWrite) return fixture.settingsWrite(res, send, item, input)
            return send(Object.assign(item, input))
        })
    }

    function applyLayout(input) {
        for (const { id, layout } of input.items) Object.assign(snapshot.items.find(item => item.id === id).layout, layout)
        rotateVersions(Object.keys(input.expected_versions))
    }
    return { fixture, snapshot, writes, rotateVersions, applyLayout }
}

function dashboardActions({ command, evaluate }) {
    const dialog = '[data-slot="dialog-content"]'
    const click = (label, selector = "[data-dashboard-scroll] button") => waitFor(() => evaluate((selector, label) => {
        const button = [...document.querySelectorAll(selector)].find(button =>
            !button.matches(':disabled, [aria-disabled="true"], [data-disabled]:not([data-disabled="false"])') &&
            (button.textContent.trim() === label || button.getAttribute("aria-label") === label))
        if (!button) return false
        button.click()
        return true
    }, selector, label), label)
    const input = (label, value, scope = dialog) => waitFor(() => evaluate((scope, label, value) => {
        const input = [...document.querySelectorAll(scope + " input")].find(input =>
            input.getAttribute("aria-label") === label || input.closest("label")?.textContent.trim() === label)
        if (!input || input.disabled) return false
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value)
        input.dispatchEvent(new Event("input", { bubbles: true }))
        return true
    }, scope, label, value), label)
    const key = async (key, code) => {
        const event = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
        await command("Input.dispatchKeyEvent", { type: "keyDown", ...event })
        await command("Input.dispatchKeyEvent", { type: "keyUp", ...event })
    }
    const filterButton = tile => tile + ' button[aria-label="Filters"]'
    const filterTags = async tile => {
        await click("Filters", filterButton(tile))
        await waitFor(() => evaluate(() => {
            const entry = [...document.querySelectorAll('[data-slot="dropdown-menu-content"][data-open] [role=menuitem]')]
                .find(node => /^Tags \(\d+\)$/.test(node.textContent.trim()))
            if (!entry || entry.hasAttribute("data-disabled")) return false
            entry.click()
            return true
        }), "open tag filter")
    }
    const filterOption = async (tile, group, value, select = true) => {
        const radios = '[data-slot="dropdown-menu-sub-content"][data-open] [role=menuitemradio]'
        await click("Filters", filterButton(tile))
        await waitFor(() => evaluate(group => {
            const trigger = [...document.querySelectorAll('[data-slot="dropdown-menu-sub-trigger"]')]
                .find(node => node.textContent.trim() === group)
            if (!trigger) return false
            trigger.focus()
            return true
        }, group), group)
        await key("ArrowRight", 39)
        if (select) await click(value, radios)
        else await waitFor(() => evaluate((radios, value) => [...document.querySelectorAll(radios)]
            .some(node => node.textContent.trim() === value && node.getAttribute("aria-checked") === "true"),
        radios, value), value + " is checked")
        for (let attempt = 0; attempt < 2; attempt++) {
            if (await evaluate(selector => document.querySelector(selector)?.getAttribute("aria-expanded") !== "true", filterButton(tile))) break
            await key("Escape", 27)
        }
        await waitFor(() => evaluate(selector => document.querySelector(selector)?.getAttribute("aria-expanded") !== "true",
            filterButton(tile)), "close filters")
    }
    const text = value => waitFor(() => evaluate(value => document.body.textContent.includes(value), value), value)
    const toast = title => waitFor(() => evaluate(title => {
        const active = [...document.querySelectorAll('[data-slot="toast"]:not([data-ending-style]) [data-slot="toast-title"]')]
        const matches = active.filter(node => node.textContent === title)
        const dock = document.querySelector(".dashboard-dock")
        const dialog = document.querySelector('[data-slot="dialog-content"]')
        return matches.length === 1 && !dock?.textContent.includes(title) && !dialog?.textContent.includes(title)
    }, title), "single Dashboard toast: " + title)
    const viewport = (width, height = 800) => command("Emulation.setDeviceMetricsOverride", {
        width, height, deviceScaleFactor: 1, mobile: false,
    })
    const breakpoint = name => waitFor(() => evaluate(name =>
        document.querySelector("[data-dashboard-grid]")?.dataset.breakpoint === name, name), name)
    const headerAddAtRight = (tile, label) => evaluate((tile, label) => {
        const buttons = [...document.querySelectorAll(tile + " button")].filter(button => button.ariaLabel === label)
        const header = buttons[0]?.closest("header")
        if (buttons.length !== 1 || !header) return false
        const filter = document.querySelector(tile + ' button[aria-label="Filters"]')
        return !!filter && Math.abs(buttons[0].getBoundingClientRect().right - filter.getBoundingClientRect().right) <= 1
    }, tile, label)
    const coordinate = (containerId, x, y) => waitFor(() => evaluate((containerId, x, y) => {
        const item = document.querySelector('[data-container-id="' + containerId + '"]')
        const grid = item?.parentElement
        if (!grid) return false
        const rect = item.getBoundingClientRect()
        const bounds = grid.getBoundingClientRect()
        return Math.abs(Math.round(rect.left - bounds.left) - x) <= 1 && Math.round(rect.top - bounds.top) === y
    }, containerId, x, y), "tile position " + containerId)
    const drag = async (containerId, targetId, { touch = false, resize = false, deltaY = 0 } = {}) => {
        const points = await evaluate((containerId, targetId, resize, deltaY) => {
            const tile = document.querySelector('[data-container-id="' + containerId + '"]')
            const target = document.querySelector('[data-container-id="' + targetId + '"]')
            const handle = tile.querySelector(resize ? ".react-resizable-handle" : "[data-dashboard-grip]")
            const { x, y, width, height } = handle.getBoundingClientRect()
            const start = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
            const to = target.getBoundingClientRect()
            const from = tile.getBoundingClientRect()
            return { start, end: { x: Math.round(start.x + to.x - from.x), y: Math.round(start.y + to.y - from.y + deltaY) } }
        }, containerId, targetId, resize, deltaY)
        if (touch) {
            await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
            await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points.start] })
            await command("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [points.end] })
            await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
            await command("Emulation.setTouchEmulationEnabled", { enabled: false })
        } else {
            await command("Input.dispatchMouseEvent", { type: "mousePressed", ...points.start, button: "left", clickCount: 1 })
            await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...points.end, buttons: 1 })
            if (resize) await waitFor(() => evaluate(id =>
                document.querySelector('[data-container-id="' + id + '"]').classList.contains("resizing"), containerId),
            "active pointer resize")
            await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...points.end, button: "left" })
        }
    }
    const xAt = (x, columns) => evaluate((x, columns) => {
        const width = document.querySelector("[data-dashboard-grid]").getBoundingClientRect().width
        return Math.round(x * (width + 12) / columns)
    }, x, columns)
    return { dialog, click, input, key, filterTags, filterOption, text, toast, viewport, breakpoint, headerAddAtRight, coordinate, drag, xAt }
}

async function buttonSurfacesAreOpaque(evaluate, selector) {
    return evaluate(selector => {
        const buttons = [...document.querySelectorAll(selector)]
        const canvas = new OffscreenCanvas(1, 1)
        const pixel = canvas.getContext("2d", { willReadFrequently: true })
        return buttons.length > 0 && buttons.every(button => {
            const style = getComputedStyle(button)
            // Sampling the background checks alpha for both RGB and CSS theme colors such as OKLCH.
            pixel.clearRect(0, 0, 1, 1)
            pixel.fillStyle = style.backgroundColor
            pixel.fillRect(0, 0, 1, 1)
            return style.opacity === "1" && pixel.getImageData(0, 0, 1, 1).data[3] === 255
        })
    }, selector)
}

test("Dashboard floating controls keep the last tile reachable and the native gutter stable in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const table = dashboardItem(290, "Scrolling table", "table", gridRect(0, 0, 4, 3),
        gridRect(0, 0, 3, 3), gridRect(0, 0, 2, 3))
    const catalog = dashboardItem(291, "Last catalog", "catalog", gridRect(0, 7, 4, 3),
        gridRect(0, 7, 3, 3), gridRect(0, 7, 2, 3))
    const { fixture, writes } = editableDashboardFixture([table, catalog])
    fixture.libraryResponse = send => send({ items: Array.from({ length: 28 }, (_, index) => ({
        id: id(820 + index), title: "Study row " + index, type: "note", tags: [],
    })), has_more: false })

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const viewport = (width, height) => command("Emulation.setDeviceMetricsOverride",
            { width, height, deviceScaleFactor: 1, mobile: false })
        const measure = () => evaluate(id => {
            const area = document.querySelector("[data-dashboard-scroll]")
            const header = document.querySelector("header")
            const grid = document.querySelector("[data-dashboard-grid]")
            const dock = document.querySelector(".dashboard-dock")
            const button = dock?.querySelector('[aria-label="Dashboard editing controls"] button:last-of-type')
            const last = document.querySelector('[data-container-id="' + id + '"]')
            if (!area || !grid || !button || !last) return null
            const a = area.getBoundingClientRect()
            const g = grid.getBoundingClientRect()
            const d = dock.getBoundingClientRect()
            const h = header.getBoundingClientRect()
            return { left: a.left, right: a.right, top: a.top, bottom: a.bottom, headerBottom: h.bottom, headerRight: h.right,
                leftSpace: g.left - a.left, rightSpace: a.right - g.right, buttonRight: button.getBoundingClientRect().right,
                dockTop: d.top, dockBottom: d.bottom,
                lastBottom: last.getBoundingClientRect().bottom, gridWidth: g.width, overflow: area.scrollHeight > area.clientHeight,
                outerWidth: document.documentElement.scrollWidth, pageWidth: window.innerWidth, scrollWidth: area.scrollWidth,
                clientWidth: area.clientWidth, gutter: getComputedStyle(area).scrollbarGutter }
        }, catalog.id)
        const transparentControls = () => evaluate(() => {
            const group = document.querySelector('[aria-label="Dashboard editing controls"]')
            const style = getComputedStyle(group)
            const item = group.querySelector("button")
            return style.backgroundColor === "rgba(0, 0, 0, 0)" && style.borderTopWidth === "0px" &&
                style.borderRadius === "0px" && style.boxShadow === "none" && style.columnGap === "6px" &&
                Math.abs(item.getBoundingClientRect().left - group.getBoundingClientRect().left) <= 1
        })
        await viewport(1250, 800)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await waitFor(measure, "Dashboard dock and grid")
        for (const [width, point] of [[1250, "desktop"], [760, "tablet"], [320, "mobile"]]) {
            await viewport(width, 800)
            await ui.breakpoint(point)
            const before = await waitFor(async () => {
                const result = await measure()
                return result?.right === width && result.overflow && result.bottom === 800 ? result : null
            }, "full-height scrolling region")
            assert.equal(before.top, before.headerBottom)
            assert.equal(before.left, 0)
            assert.equal(before.gutter, "stable both-edges")
            assert.ok(Math.abs(before.leftSpace - before.rightSpace) <= 1)
            assert.ok(Math.abs(before.buttonRight - before.headerRight) <= 1)
            assert.equal(before.outerWidth, before.pageWidth)
            assert.equal(before.scrollWidth, before.clientWidth)
            assert.ok(await evaluate(() => {
                const pencil = document.querySelector('.dashboard-dock button[aria-label="Edit dashboard"]')
                return pencil && pencil.textContent.trim() === "" && !document.querySelector("[data-dashboard-scroll] h1")
            }))

            assert.ok(await transparentControls())
            assert.ok(await buttonSurfacesAreOpaque(evaluate, ".dashboard-dock button"))
            await ui.click("Edit dashboard")
            assert.ok(await transparentControls())
            assert.ok(await buttonSurfacesAreOpaque(evaluate, ".dashboard-dock button"))
            await waitFor(() => evaluate(() => document.activeElement?.textContent.trim() === "Add container"),
                "focus moved into editing controls")
            await evaluate(() => {
                const area = document.querySelector("[data-dashboard-scroll]")
                area.scrollTop = area.scrollHeight
            })
            const editing = await waitFor(async () => {
                const result = await measure()
                return result.dockBottom <= 800 && result.lastBottom < result.dockTop ? result : null
            }, "last tile clears the floating controls")
            assert.ok(Math.abs(editing.buttonRight - editing.headerRight) <= 1)
            assert.ok(await evaluate(() => {
                const area = document.querySelector("[data-dashboard-scroll]")
                const before = area.scrollTop
                const table = document.querySelector("[data-table-rows]")
                const catalog = document.querySelector("[data-catalog-scroll]")
                table.scrollTop = table.scrollHeight
                catalog.scrollTop = catalog.scrollHeight
                return table.scrollTop > 0 && catalog.scrollTop > 0 && area.scrollTop === before
            }))

            await ui.click("Cancel", ".dashboard-dock button")
            await waitFor(() => evaluate(() => document.activeElement?.getAttribute("aria-label") === "Edit dashboard"),
                "focus returned to the pencil")
            await viewport(width, 1300)
            const tall = await waitFor(async () => {
                const result = await measure()
                return result.bottom === 1300 && !result.overflow ? result : null
            }, "scrollbar-free layout")
            assert.equal(tall.gridWidth, before.gridWidth)
            assert.ok(Math.abs(tall.buttonRight - tall.headerRight) <= 1)
        }
        await ui.click("Toggle theme", "header button")
        await ui.click("Light", '[role="menuitem"]')
        await waitFor(() => evaluate(() => document.documentElement.classList.contains("light")), "light theme")
        await ui.click("Edit dashboard")
        assert.ok(await buttonSurfacesAreOpaque(evaluate, ".dashboard-dock button"))
        await ui.click("Cancel", ".dashboard-dock button")
        for (const width of [1250, 760, 320]) {
            await viewport(width, 800)
            const light = await waitFor(async () => {
                const result = await measure()
                return result?.right === width && result.overflow && result.bottom === 800 ? result : null
            }, "light theme scroll geometry")
            assert.ok(Math.abs(light.leftSpace - light.rightSpace) <= 1)
            assert.equal(light.outerWidth, light.pageWidth)
            assert.ok(light.dockBottom <= 800)
        }
        assert.deepEqual(writes, [])
    })
})

test("Dashboard previews snapped drag, resize, and swap destinations before committing in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const first = dashboardItem(292, "First shortcut", "single", gridRect(0, 0), gridRect(0, 0), gridRect(0, 0))
    const second = dashboardItem(293, "Second shortcut", "single", gridRect(3, 0, 2), gridRect(3, 0, 2), gridRect(1, 0))
    const table = dashboardItem(294, "Resize table", "table", gridRect(0, 2, 4, 3),
        gridRect(0, 2, 3, 3), gridRect(0, 2, 2, 3))
    const blocker = dashboardItem(295, "Resize blocker", "single", gridRect(0, 6), gridRect(0, 6), gridRect(0, 14))
    const { fixture, writes } = editableDashboardFixture([first, second, table, blocker])

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const begin = async (item, { touch = false, resize = false } = {}) => {
            const start = await evaluate((id, resize) => {
                const tile = document.querySelector('[data-container-id="' + id + '"]')
                const handle = tile.querySelector(resize ? ".react-resizable-handle" : "[data-dashboard-grip]")
                const bounds = handle.getBoundingClientRect()
                return { x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + bounds.height / 2) }
            }, item.id, resize)
            let current = start
            if (touch) {
                await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
                await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] })
            } else await command("Input.dispatchMouseEvent", { type: "mousePressed", ...start, button: "left", clickCount: 1 })
            return {
                move: async (dx, dy) => {
                    current = { x: start.x + dx, y: start.y + dy }
                    if (touch) await command("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [current] })
                    else await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...current, buttons: 1 })
                },
                end: async (cancel = false) => {
                    if (touch) {
                        await command("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] })
                        await command("Emulation.setTouchEmulationEnabled", { enabled: false })
                    } else await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...current, button: "left" })
                },
            }
        }
        const outlines = () => evaluate(() => {
            const grid = document.querySelector(".react-grid-layout").getBoundingClientRect()
            return [...document.querySelectorAll(".dashboard-native-preview .react-grid-placeholder, [data-placement-preview]")]
                .map(node => {
                    const rect = node.getBoundingClientRect()
                    return { state: node.dataset.placementPreview ?? "native", x: Math.round(rect.left - grid.left),
                        y: Math.round(rect.top - grid.top), width: Math.round(rect.width), height: Math.round(rect.height),
                        border: getComputedStyle(node).borderTopStyle }
                })
        })
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.click("Edit dashboard")
        let input = await begin(first)
        const col1 = await ui.xAt(1, 12)
        const col3 = await ui.xAt(3, 12)
        await input.move(col1, 0)
        await waitFor(async () => (await outlines()).some(o => o.state === "native" && o.x === col1 && o.height === 88),
            "native placeholder on the current cell")
        await input.move(col3, 0)
        const swap = await waitFor(async () => {
            const result = await outlines()
            return result.length === 2 ? result : null
        }, "both swap destinations")
        assert.deepEqual(swap.map(o => [o.state, o.x, o.height, o.border]), [
            ["valid", col3, 88, "solid"], ["swap-partner", 0, 88, "double"],
        ])
        assert.ok(swap[1].width > swap[0].width)
        await input.end()
        await ui.coordinate(first.id, col3, 0)
        await ui.coordinate(second.id, 0, 0)
        await waitFor(async () => (await outlines()).length === 0, "cleared swap preview")

        input = await begin(table, { resize: true })
        await input.move(0, 100)
        await waitFor(async () => (await outlines()).some(o => o.state === "native" && o.height === 388),
            "valid resized destination")
        await input.move(await ui.xAt(7, 12), 100)
        await waitFor(async () => (await outlines()).some(o => o.state === "invalid" && o.border === "dashed"),
            "invalid aspect ratio")
        await input.end()
        await ui.text("That position or size is unavailable.")
        const tableHeight = () => evaluate(id => document.querySelector('[data-container-id="' + id + '"]').offsetHeight, table.id)
        assert.equal(await tableHeight(), 288)

        input = await begin(table, { resize: true })
        await input.move(0, 200)
        await waitFor(async () => (await outlines()).some(o => o.state === "invalid" && o.height === 488),
            "invalid collision shows the requested footprint")
        await input.end()
        assert.equal(await tableHeight(), 288)

        input = await begin(table, { touch: true, resize: true })
        await input.move(0, 100)
        await waitFor(async () => (await outlines()).some(o => o.height === 388), "touch resize preview")
        await input.end()
        await waitFor(async () => await tableHeight() === 388 && (await outlines()).length === 0, "touch resize commit")

        input = await begin(first)
        await input.move(0, 100)
        await waitFor(async () => (await outlines()).length > 0, "preview before Escape")
        await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" })
        await input.end()
        await waitFor(async () => (await outlines()).length === 0, "Escape clears the preview")
        await ui.coordinate(first.id, col3, 0)

        await ui.viewport(390)
        await ui.breakpoint("mobile")
        input = await begin(first, { touch: true })
        await input.move(await ui.xAt(1, 2), 0)
        await waitFor(async () => (await outlines()).some(o => o.state === "swap-partner"), "touch swap preview")
        await input.end(true)
        await waitFor(async () => (await outlines()).length === 0, "touch cancellation clears the preview")
        await ui.coordinate(first.id, 0, 0)

        input = await begin(first, { touch: true })
        await input.move(0, 70)
        await waitFor(async () => (await outlines()).some(o => o.y === 100), "start a move before scrolling")
        await evaluate(() => { document.querySelector("[data-dashboard-scroll]").scrollTop = 100 })
        await waitFor(async () => (await outlines()).some(o => o.state === "invalid" && o.y === 200),
            "scrolled grid updates the stationary pointer's destination")
        await input.end()
        await ui.coordinate(first.id, 0, 0)
        await waitFor(async () => (await outlines()).length === 0, "scroll gesture cleared")
        assert.deepEqual(writes, [])
    })
})

test("Dashboard previews only out-of-tolerance geometry and saves reviewed repairs in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const table = dashboardItem(294, "Legacy table", "table", gridRect(0, 0, 6, 3),
        gridRect(0, 0), gridRect(0, 0))
    const shortcut = dashboardItem(295, "Compact shortcut", "single", gridRect(11, 0),
        gridRect(5, 0), gridRect(1, 4))
    const calendar = dashboardItem(296, "Small calendar", "calendar",
        gridRect(0, 5, 3, 4), gridRect(0, 5, 3, 4), gridRect(0, 5, 2, 4), "event")
    const { fixture, snapshot, writes } = editableDashboardFixture([table, shortcut, calendar])
    fixture.libraryResponse = send => send({ items: Array.from({ length: 8 }, (_, index) => ({
        id: id(900 + index), title: "Test row " + index, type: "note", tags: [],
    })), has_more: false })
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const selector = item => `[data-container-id="${item.id}"]`
        const warning = shown => waitFor(() => evaluate(shown =>
            !!document.querySelector("[data-dashboard-repair]") === shown, shown), "layout warning visibility")
        const height = () => evaluate(selector => document.querySelector(selector)?.offsetHeight, selector(table))
        await ui.viewport(1200)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.breakpoint("desktop")
        await ui.coordinate(shortcut.id, await ui.xAt(11, 12), 0)
        await warning(false)
        const offset = 1200 - await evaluate(() => document.querySelector("[data-dashboard-grid]").offsetWidth)
        await ui.viewport(1220 + offset)
        await warning(false)
        assert.equal(await height(), 288)
        await waitFor(() => evaluate(selector => {
            const viewport = document.querySelector(selector + " [data-table-rows]")
            if (!viewport) return false
            const bounds = viewport.getBoundingClientRect()
            return [...viewport.querySelectorAll("[role=row]")].filter(row => {
                const rect = row.getBoundingClientRect()
                return rect.top >= bounds.top && rect.bottom <= bounds.bottom
            }).length >= 3
        }, selector(table)), "three fully visible table rows")
        await ui.viewport(1280 + offset)
        await warning(true)
        await waitFor(async () => await height() === 388, "proposed table height")
        await ui.viewport(1220 + offset)
        await warning(false)
        await waitFor(async () => await height() === 288, "original table height")
        await ui.viewport(1280 + offset)
        await warning(true)
        await waitFor(async () => await height() === 388, "deterministic table repair")
        assert.equal(writes.length, 0)

        await ui.click("Edit dashboard")
        await ui.click("Cancel")
        assert.equal(writes.length, 0)
        await ui.click("Edit dashboard")
        await ui.viewport(760)
        await ui.breakpoint("tablet")
        await ui.coordinate(shortcut.id, await ui.xAt(5, 6), 0)
        await warning(true)
        await waitFor(() => evaluate((single, calendar) => {
            const root = document.querySelector(calendar)
            const day = root?.querySelector("[data-calendar-day]")
            const navigation = root?.querySelector('button[aria-label="Next month"]')
            return day?.getBoundingClientRect().width >= 28 && !!navigation?.offsetWidth &&
                root.getBoundingClientRect().width >= 280 &&
                !!document.querySelector(single + ' [data-single-view="compact"]')
        }, selector(shortcut), selector(calendar)), "compact tablet shortcut and usable calendar")
        // Save from tablet. The mobile repair remains local until mobile is reviewed in an edit.
        await ui.click("Save")
        await ui.click("Edit dashboard")
        assert.deepEqual(Object.keys(writes[0].input.expected_versions), ["desktop", "tablet"])
        assert.deepEqual(snapshot.items[0].layout.mobile, gridRect(0, 0))
        await ui.click("Cancel")
        for (const viewport of [320, 575]) {
            await ui.viewport(viewport)
            await ui.breakpoint("mobile")
            await warning(true)
            const measure = () => evaluate((single, calendar) => {
                const root = document.querySelector(calendar)
                const day = root?.querySelector("[data-calendar-day]")
                return {
                    dayWidth: day?.getBoundingClientRect().width,
                    tileWidth: root?.offsetWidth,
                    gridWidth: root?.closest("[data-dashboard-grid]").offsetWidth,
                    compact: !!document.querySelector(single + ' [data-single-view="compact"]'),
                }
            }, selector(shortcut), selector(calendar))
            await waitFor(async () => {
                const { dayWidth, tileWidth, gridWidth, compact } = await measure()
                return dayWidth >= 28 && tileWidth >= Math.min(280, gridWidth) && compact
            }, `mobile compact shortcut and calendar at ${viewport}px`).catch(async error => {
                assert.fail(`${error.message}: ${JSON.stringify(await measure())}`)
            })
        }
        assert.equal(writes.length, 1)
    })
})

test("Dashboard keeps the grid editable when a legacy tile has no valid placement in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const blockers = Array.from({ length: 29 }, (_, index) => dashboardItem(700 + index, "Catalog " + index, "catalog",
        gridRect(0, index * 103 + Math.min(index, 14), 12, 100), gridRect(0, index * 3, 3, 3),
        gridRect(0, index * 3, 2, 3)))
    const legacy = dashboardItem(729, "Unplaced table", "table", gridRect(14, 2801),
        gridRect(0, 87, 3, 3), gridRect(0, 87, 2, 3))
    const { fixture, writes } = editableDashboardFixture([...blockers, legacy])
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        await ui.viewport(1200)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await waitFor(() => evaluate(() => {
            const grid = document.querySelector("[data-dashboard-grid]")
            if (!grid) return false
            grid.style.width = "12000px"
            return true
        }), "measure an unusually wide grid")
        await ui.text("Some containers need a new position.")
        await ui.click("Edit dashboard")
        await ui.click("Find space")
        await ui.text("No placement fits.")
        assert.equal(await evaluate(() => [...document.querySelectorAll("[data-dashboard-scroll] button")]
            .find(button => button.textContent.trim() === "Save")?.disabled), true)
        const shrink = id => evaluate(id => document.querySelector('[data-container-id="' + id + '"] [data-dashboard-grip]')
            .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: true, bubbles: true })), id)
        await shrink(blockers[0].id)
        await waitFor(() => evaluate(id => document.querySelector('[data-container-id="' + id + '"]').offsetHeight === 9888,
            blockers[0].id), "first row freed")
        await shrink(blockers[0].id)
        await ui.coordinate(legacy.id, await ui.xAt(11, 12), 9800)
        assert.deepEqual(writes, [])
        await ui.click("Save")
        await ui.click("Edit dashboard")
        assert.equal(writes.length, 1)
        assert.deepEqual(writes[0].input.items.map(item => item.id), [blockers[0].id, legacy.id])
    })
})

test("Dashboard minimum-width footer controls and layout gestures work with 30 tiles in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const views = [...Array(8).fill("table"), ...Array(8).fill("catalog"),
        ...Array(7).fill("single"), ...Array(7).fill("calendar")]
    const items = views.map((view, index) => {
        const [desktop, tablet, mobile, height] = {
            table: [3, 3, 2, 3], catalog: [3, 3, 2, 3], single: [2, 2, 1, 1], calendar: [4, 4, 2, 4],
        }[view]
        const y = index * 6
        const type = view === "calendar" || view === "single" ? "event" : "note"
        const item = dashboardItem(300 + index, view + " " + index, view,
            gridRect(0, y, desktop, height), gridRect(0, y, tablet, height), gridRect(0, y, mobile, height), type)
        if (view === "single") item.item_id = id(999)
        if (view === "calendar") Object.assign(item, { filter_tags: [id(1)], filter_match: "any" })
        return item
    })
    const { fixture, writes } = editableDashboardFixture(items)
    let monthReads = 0
    fixture.shortcutResponse = (send, route, url) => {
        if (route === "/events/" + id(999)) {
            send({ id: id(999), title: "Shared meeting", tags: [], timezone: "UTC", start_time: stamp })
        } else if (route === "/events/" + id(999) + "/next-occurrence") send(null)
        else if (route === "/events/occurrences") {
            // Only the calendars use this filter. The global reminders have their own reads.
            if (url.searchParams.get("tags") === id(1)) monthReads += 1
            return false
        } else return false
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const tile = `[data-container-id="${items[0].id}"]`
        const reads = route => fixture.requests.filter(request => request.method === "GET" && request.route === route).length
        await ui.viewport(1400)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await waitFor(() => evaluate(() =>
            document.querySelectorAll("[data-container-id]").length === 30 &&
            document.querySelectorAll("[data-single-state=ready]").length === 7 &&
            document.querySelectorAll("[data-calendar-scroll] [role=grid]").length === 7 &&
            document.querySelectorAll("[data-listing-scroll]").length === 23) && reads("/library") === 16 &&
            reads("/events/" + id(999) + "/next-occurrence") >= 1 && monthReads >= 1,
        "all Dashboard queries settled")
        const observedRoutes = ["/containers/", "/library", "/events/" + id(999),
            "/events/" + id(999) + "/next-occurrence"]
        const initial = observedRoutes.map(reads)
        assert.deepEqual(initial, [1, 16, 1, 1])
        assert.equal(monthReads, 1)

        await ui.click("Edit dashboard")
        await ui.drag(items[0].id, items[0].id, { deltaY: 100 })
        await ui.coordinate(items[0].id, 0, 100)
        await ui.drag(items[0].id, items[0].id, { resize: true, deltaY: 100 })
        await waitFor(() => evaluate(selector => document.querySelector(selector).offsetHeight === 388, tile), "resized table")
        await ui.viewport(760)
        await ui.breakpoint("tablet")
        await ui.viewport(320)
        await ui.breakpoint("mobile")
        await ui.coordinate(items[0].id, 0, 0)
        assert.deepEqual(observedRoutes.map(reads), initial)
        assert.equal(monthReads, 1)
        assert.deepEqual(writes, [])

        await evaluate(selector => {
            const field = document.querySelector(selector + ' input[aria-label="Search table 0"]')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "new filter")
            field.dispatchEvent(new Event("input", { bubbles: true }))
        }, tile)
        const selector = tile + ' button[aria-label="Save filters"]'
        const point = await waitFor(() => evaluate(selector => {
            const button = document.querySelector(selector)
            if (!button) return false
            button.scrollIntoView({ block: "nearest" })
            const { left, right, top, height } = button.getBoundingClientRect()
            return { x: Math.floor(right - 2), y: Math.floor(top + height / 2),
                reachable: [left + 2, right - 2].every(x => button.contains(document.elementFromPoint(x, top + height / 2))) }
        }, selector), "minimum-width Save filters")
        assert.equal(point.reachable, true)
        await waitFor(() => reads("/library") === 17, "only the edited table refetches")
        await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
        await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] })
        await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        await waitFor(() => writes.some(write => write.input?.filter_query === "new filter"), "save by touch")
        await waitFor(() => evaluate(selector => !document.querySelector(selector), selector), "saved filters")
        await ui.click("Cancel")
    })
})

test("Dashboard editing swaps tiles, preserves breakpoints, and recovers interrupted saves in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 75_000,
}, async () => {
    const a = dashboardItem(71, "First tile", "single", gridRect(0, 0), gridRect(0, 1), gridRect(0, 0))
    const b = dashboardItem(72, "Second tile", "single", gridRect(2, 0), gridRect(2, 1), gridRect(1, 0))
    const c = dashboardItem(73, "Wide tile", "table", gridRect(4, 0, 4, 3), gridRect(0, 4, 3, 3), gridRect(0, 5, 2, 3))
    const { fixture, snapshot, writes, rotateVersions, applyLayout } = editableDashboardFixture([a, b, c])
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.click("Edit dashboard")
        await ui.breakpoint("desktop")
        await ui.coordinate(a.id, 0, 0)
        await ui.drag(a.id, b.id)
        const desktopX = await ui.xAt(2, 12)
        await ui.coordinate(a.id, desktopX, 0)
        await ui.coordinate(b.id, 0, 0)
        await ui.drag(a.id, c.id)
        await ui.toast("That position or size is unavailable.")
        await ui.coordinate(a.id, desktopX, 0)
        assert.equal(writes.length, 0)

        await ui.viewport(390)
        await ui.breakpoint("mobile")
        await ui.coordinate(a.id, 0, 0)
        await ui.drag(a.id, b.id, { touch: true })
        await ui.coordinate(a.id, await ui.xAt(1, 2), 0)
        await ui.viewport(1250)
        await ui.breakpoint("desktop")
        await ui.coordinate(a.id, await ui.xAt(2, 12), 0)
        await evaluate(() => document.querySelector('a[href="/library"]').click())
        await ui.text("Leave the Dashboard?")
        await ui.click("Stay", ui.dialog + " button")
        await ui.click("Cancel")
        await ui.coordinate(a.id, 0, 0)
        assert.equal(writes.length, 0)

        await ui.click("Edit dashboard")
        await evaluate(id => document.querySelector('[data-container-id="' + id + '"] [data-dashboard-grip]').focus(), a.id)
        await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight" })
        await ui.coordinate(a.id, await ui.xAt(1, 12), 0)
        await ui.drag(a.id, a.id, { resize: true, deltaY: 100 })
        await waitFor(() => evaluate(id =>
            Math.round(document.querySelector('[data-container-id="' + id + '"]').getBoundingClientRect().height) === 188, a.id),
        "pointer resize")
        await ui.click("Cancel")
        await ui.coordinate(a.id, 0, 0)

        await ui.click("Edit dashboard")
        await ui.drag(a.id, b.id)
        await ui.coordinate(a.id, desktopX, 0)
        fixture.layoutWrite = (_res, send) => {
            snapshot.items[2].layout.desktop.y = 4
            rotateVersions(["desktop"])
            fixture.snapshotError = true
            send({ detail: { code: "layout_stale", breakpoint: "desktop" } }, 409)
        }
        await ui.click("Save")
        await waitFor(() => evaluate(() => document.querySelector("[data-dashboard-recovery]")
            ?.textContent.includes("Could not check the saved layout.")), "persistent layout recovery")
        await ui.coordinate(a.id, desktopX, 0)
        fixture.snapshotError = false
        await ui.click("Check saved layout")
        await ui.toast("The saved layout changed.")
        await ui.coordinate(a.id, desktopX, 0)
        const reviewedVersion = snapshot.layout_versions.desktop
        fixture.layoutWrite = (_res, send) => {
            const rectangle = gridRect(0, 2)
            snapshot.items[0].layout.desktop = rectangle
            rotateVersions(["desktop"])
            send({ detail: { code: "layout_interrupted",
                confirmed: [{ id: a.id, breakpoint: "desktop", phase: "temporary", rectangle }], uncertain: null } }, 503)
        }
        await ui.click("Save")
        await ui.toast("The save was interrupted.")
        await ui.coordinate(a.id, desktopX, 0)
        const interruptedVersion = snapshot.layout_versions.desktop
        fixture.layoutWrite = (res, _send, batch) => {
            applyLayout(batch)
            // Send a truncated response body. Chrome may replay a request whose connection
            // closes before it receives any headers, which is not an editor-level retry.
            res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "256" })
            res.write("{", () => res.destroy())
        }
        await ui.click("Save")
        await ui.toast("Dashboard layout saved")
        assert.equal(await evaluate(() => document.querySelector("[data-dashboard-recovery]")), null)
        await ui.click("Edit dashboard")
        await ui.coordinate(a.id, desktopX, 0)
        assert.equal(writes.length, 3)
        for (const { input } of writes) {
            assert.deepEqual(input.items, [
                { id: a.id, layout: { desktop: { ...a.layout.desktop, x: 2 } } },
                { id: b.id, layout: { desktop: { ...b.layout.desktop, x: 0 } } },
            ])
        }
        assert.deepEqual(writes.map(write => write.input.expected_versions.desktop),
            [layoutVersions.desktop, reviewedVersion, interruptedVersion])
        assert.deepEqual(snapshot.items[0].layout.mobile, a.layout.mobile)
    })
})

test("Dashboard fills a visible gap and scrolls to a container added below it in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const left = dashboardItem(82, "Left catalog", "catalog", gridRect(0, 0, 4, 3),
        gridRect(0, 0, 3, 3), gridRect(0, 0, 2, 3))
    const right = dashboardItem(83, "Right catalog", "catalog", gridRect(7, 0, 5, 3),
        gridRect(3, 0, 3, 3), gridRect(0, 3, 2, 3))
    const { fixture, snapshot, writes } = editableDashboardFixture([left, right])
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const add = async title => {
            await ui.click("Add container")
            await ui.click("Note", ui.dialog + " button")
            await ui.click("Catalog", ui.dialog + " button")
            await ui.input("Container title", title)
            await ui.click("Finish", ui.dialog + " button")
            const item = await waitFor(() => snapshot.items.find(item => item.title === title), "created container " + title)
            await waitFor(() => evaluate(id => !!document.querySelector(`[data-container-id="${id}"]`) &&
                !document.querySelector('[role="dialog"]'), item.id),
                "rendered container " + title)
        }
        await ui.viewport(1250, 500)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.breakpoint("desktop")
        await ui.click("Edit dashboard")
        await add("Gap catalog")
        assert.deepEqual(writes[0].input.layout.desktop, gridRect(4, 0, 3, 3))
        assert.equal(await evaluate(() => document.querySelector("[data-dashboard-scroll]").scrollTop), 0)
        await add("Below screen")
        await waitFor(() => evaluate(id => {
            const tile = document.querySelector(`[data-container-id="${id}"]`).getBoundingClientRect()
            const area = document.querySelector("[data-dashboard-scroll]")
            const bounds = area.getBoundingClientRect()
            return area.scrollTop > 0 && tile.top + area.scrollTop >= bounds.bottom &&
                tile.top >= bounds.top && tile.bottom <= bounds.bottom
        }, snapshot.items.at(-1).id), "new container scrolls fully into view")
        assert.deepEqual(snapshot.items.slice(0, 2).map(item => item.layout), [left.layout, right.layout])

        snapshot.items = []
        await command("Page.reload")
        await ui.text("Add your first container")
        await ui.click("Edit dashboard")
        await add("First catalog")
        assert.deepEqual(writes.at(-1).input.layout.desktop, gridRect(0, 0, 3, 3))
    })
})

test("Onboarding waits for a saved Note Table and supports close, skip, and replay in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const { fixture, snapshot, writes } = editableDashboardFixture([])
    const progress = { completed: [], skipped: false }
    let rejectCompletion = true
    fixture.shortcutResponse = (send, route, _url, method) => {
        if (route === "/auth/onboarding") {
            send(fixture.owner === "alice" ? progress : { skipped: true, completed: [] })
        } else if (method === "POST" && route === "/auth/onboarding/skip") {
            progress.skipped = true
            send(progress)
        } else if (method === "POST" && route === "/auth/onboarding/complete") {
            if (rejectCompletion) {
                rejectCompletion = false
                send({ detail: "Fixture progress failure" }, 503)
                return true
            }
            if (!progress.completed.includes("note_table")) progress.completed.push("note_table")
            send(progress)
        } else return false
        return true
    }
    await withReliabilityBrowser(fixture.middleware, async ({ command, evaluate }, libraryUrl) => {
        const click = async selector => {
            const point = await waitFor(() => evaluate(selector => {
                const button = [...document.querySelectorAll(selector)].find(node => node.checkVisibility() && !node.disabled)
                if (!button) return false
                const { x, y, width, height } = button.getBoundingClientRect()
                const point = { x: x + width / 2, y: y + height / 2 }
                return button.contains(document.elementFromPoint(point.x, point.y)) && point
            }, selector), selector)
            await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 })
            await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 })
        }
        const highlight = selector => waitFor(() => evaluate(selector =>
            document.querySelector(selector)?.classList.contains("driver-active-element"), selector), `highlight ${selector}`)
        const intro = '.studydesk-checklist [data-item-id="note_table"]'
        const next = ".studydesk-tour .driver-popover-next-btn"
        const dashboardUrl = new URL("/", libraryUrl).href
        await command("Page.navigate", { url: dashboardUrl })
        await click(".studydesk-checklist .driver-checklist-close-btn")
        assert.deepEqual(progress, { completed: [], skipped: false })
        await click('header button[aria-label="Toggle theme"]')
        await waitFor(() => evaluate(() => {
            const light = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "Light")
            light?.click()
            return !!light
        }), "select light theme")
        await waitFor(() => evaluate(() => document.documentElement.matches(".light")), "light theme applied")
        await click('header button[aria-label="Open onboarding"]')
        await click(intro)
        await highlight('[data-tour="dashboard"]')
        assert.equal(await evaluate(() => getComputedStyle(document.querySelector(".driver-overlay path")).fill), "rgba(0, 0, 0, 0.28)")
        await click(next)
        await highlight('[data-tour="dashboard-edit"]')
        await click('[data-tour="dashboard-edit"]')
        await highlight('[data-tour="dashboard-add"]')
        await click('[data-tour="dashboard-add"]')
        await highlight('[data-tour="container-type-note"]')
        await click('[data-tour="container-type-note"]')
        await highlight('[data-tour="container-view-table"]')
        await click('[data-tour="container-view-table"]')
        await highlight('[data-tour="container-details"]')
        assert.equal(await evaluate(() => !!document.querySelector('[data-slot="dialog-content"] .studydesk-tour')), true)
        assert.deepEqual(progress.completed, [])
        assert.equal(writes.length, 0)
        await evaluate(() => {
            const input = document.querySelector('[data-tour="container-details"] input')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Physics notes")
            input.dispatchEvent(new Event("input", { bubbles: true }))
        })
        await click('[data-slot="dialog-content"] button[type="submit"]')
        await highlight('[data-tour="note-table"]')
        assert.equal(snapshot.items.length, 1)
        assert.deepEqual(progress.completed, [])
        await click(next)
        await highlight('[data-tour="dashboard-save"]')
        await click('[data-tour="dashboard-save"]')
        await highlight('[data-tour="note-table"]')
        assert.deepEqual(progress.completed, [])
        await click(next)
        await waitFor(() => evaluate(() => document.querySelector(".studydesk-tour")?.textContent.includes("Progress could not be saved")),
            "retry message after a failed progress write")
        assert.deepEqual(progress.completed, [])
        await click(next)
        await click(".studydesk-checklist-skip")
        assert.deepEqual(progress, { completed: ["note_table"], skipped: true })
        await command("Page.reload")
        await waitFor(() => evaluate(() => !!document.querySelector(".driver-checklist-panel[hidden]")), "skipped checklist stays closed")
        await click('header button[aria-label="Open onboarding"]')
        await click(intro)
        await click(next)
        await highlight('[data-tour="note-table"]')
        await click(".studydesk-tour .driver-popover-close-btn")
        assert.equal(writes.length, 1)
        assert.deepEqual(progress.completed, ["note_table"])
        await evaluate(async () => {
            await window.reliabilitySession.i18n.changeLanguage("cs")
            localStorage.setItem("vite-ui-theme", "dark")
        })
        await command("Page.reload")
        await waitFor(() => evaluate(() => document.documentElement.matches(".dark[lang=cs]")), "Czech dark theme")
        await click('header button[aria-label="Otevřít průvodce"]')
        for (const width of [320, 768, 1440]) {
            await command("Emulation.setDeviceMetricsOverride", { width, height: 600, deviceScaleFactor: 1, mobile: false })
            await waitFor(() => evaluate(width => {
                if (innerWidth !== width) return false
                const panel = document.querySelector(".driver-checklist-panel")
                const info = [...document.querySelectorAll('header button[aria-label="Otevřít průvodce"]')]
                    .find(node => node.checkVisibility())
                if (!info || !panel?.checkVisibility() || !panel.textContent.includes("Začínáme") ||
                    !panel.closest(".driver-checklist-bottom-left") || panel.getBoundingClientRect().left > 24) return false
                return [panel, info].every(node => {
                    const box = node.getBoundingClientRect()
                    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
                })
            }, width), `checklist and info button fit at ${width}px`)
        }
        const rowPoint = await evaluate(selector => {
            const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        }, intro)
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...rowPoint })
        await waitFor(() => evaluate(selector => {
            const trigger = document.querySelector(selector)
            const row = trigger.closest(".driver-checklist-item")
            const probe = document.createElement("span")
            probe.style.backgroundColor = "var(--accent)"
            probe.style.color = "var(--accent-foreground)"
            row.appendChild(probe)
            const { backgroundColor, color } = getComputedStyle(probe)
            const accentMatches = getComputedStyle(row).backgroundColor === backgroundColor &&
                [...trigger.querySelectorAll(".driver-checklist-item-title, .driver-checklist-item-description")]
                    .every(node => getComputedStyle(node).color === color)
            probe.remove()
            return trigger.matches(":hover") && accentMatches
        }, intro), "completed dark-mode row uses the accent surface and matching text on hover")
        progress.completed.push("calendar")
        await evaluate(() => window.dispatchEvent(new Event("visibilitychange")))
        await waitFor(() => evaluate(() => !!document.querySelector('.driver-checklist-item-done [data-item-id="calendar"]')),
            "returning to the tab refreshes progress written elsewhere")
        await click(intro)
        await highlight('[data-tour="dashboard"]')
        assert.equal(await evaluate(() => getComputedStyle(document.querySelector(".driver-overlay path")).fill), "rgba(0, 0, 0, 0.68)")
        assert.equal(await evaluate(() => getComputedStyle(document.querySelector('[data-tour="dashboard"]')).outlineWidth), "2px")
        fixture.owner = "bob"
        await evaluate(() => window.reliabilitySession.refreshUser())
        await waitFor(() => evaluate(() => !document.querySelector(".studydesk-tour") &&
            !!document.querySelector(".driver-checklist-panel[hidden]")), "account switch retires the active tour")
        await click('header button[aria-label="Otevřít průvodce"]')
        assert.equal(await evaluate(() => document.querySelectorAll(".driver-checklist-item-done").length), 0)
    })
})

test("Onboarding reuses an existing Note Table and follows note creation across routes in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const table = dashboardItem(94, "Study notes", "table", gridRect(0, 0, 4, 3),
        gridRect(0, 0, 4, 3), gridRect(0, 0, 2, 3))
    const { fixture, writes } = editableDashboardFixture([table])
    let note
    const submitted = []
    let completed = []
    fixture.libraryResponse = send => send({ items: note ? [note] : [], has_more: false, next_cursor: null })
    fixture.shortcutResponse = (send, route) => {
        if (route === "/auth/onboarding") return send({ skipped: true, completed }) ?? true
        if (route === "/auth/onboarding/complete") {
            completed = ["note"]
            return send({ skipped: true, completed }) ?? true
        }
        if (note && route === "/notes/" + note.id) return send(note) ?? true
        return false
    }
    const middleware = (req, res, next) => {
        if (req.method !== "POST" || req.url !== "/fixture-api/notes/") return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            const draft = JSON.parse(body)
            submitted.push(draft)
            res.setHeader("Content-Type", "application/json")
            if (submitted.length === 1) {
                res.statusCode = 422
                res.end(JSON.stringify({ detail: "Fixture validation failure" }))
                return
            }
            note = { ...draft, id: id(1050), type: "note", created_at: stamp, updated_at: stamp }
            res.statusCode = 201
            res.end(JSON.stringify({ inserted_id: note.id }))
        })
    }
    await withReliabilityBrowser(middleware, async ({ command, evaluate }, libraryUrl) => {
        const click = selector => waitFor(() => evaluate(selector => {
            const node = [...document.querySelectorAll(selector)].find(node => node.checkVisibility() && !node.disabled)
            if (!node) return false
            node.click()
            return true
        }, selector), selector)
        const highlight = selector => waitFor(() => evaluate(selector =>
            document.querySelector(selector)?.classList.contains("driver-active-element"), selector), `highlight ${selector}`)
        const next = ".studydesk-tour .driver-popover-next-btn"
        await command("Page.navigate", { url: libraryUrl })
        await waitFor(() => evaluate(() => !!document.querySelector(".driver-checklist-panel[hidden]")), "legacy checklist is hidden")
        await click('header button[aria-label="Open onboarding"]')
        await click('.studydesk-checklist [data-item-id="note"]')
        await highlight('[data-tour="note-table"]')
        await click(next)
        await highlight('[data-tour="library"]')
        await click(next)
        await highlight('[data-tour="library-add"]')
        await click('[data-tour="library-add"]')
        await highlight('[data-tour="library-create-note"]')
        await click('[data-tour="library-create-note"]')
        await highlight('[data-tour="note-editor"]')
        await click(next)
        await highlight('[data-tour="note-create"]')
        await evaluate(() => {
            const input = document.querySelector("#create-note-title")
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Optics study notes")
            input.dispatchEvent(new Event("input", { bubbles: true }))
        })
        await waitFor(() => evaluate(() => {
            const editor = document.querySelector('[data-tour="note-editor"] [contenteditable="true"]')
            editor?.focus()
            return !!editor && document.activeElement === editor
        }), "focus rich-text editor")
        await command("Input.insertText", { text: "Reflection and refraction" })
        await click('[data-tour="note-create"] [cmdk-item]:not([aria-disabled="true"])')
        await click('[data-tour="note-create"] button[type="submit"]')
        await waitFor(() => submitted.length === 1, "failed note submit")
        assert.deepEqual(completed, [])
        await highlight('[data-tour="note-create"]')
        await click('[data-tour="note-create"] button[type="submit"]')
        await highlight('[data-tour="note-table"] [data-tour="library-row"]')
        assert.ok(note.tags.length)
        assert.deepEqual(completed, [])
        await click(next)
        await highlight('[data-tour="listing-toolbar"]')
        await click(next)
        await waitFor(() => completed.includes("note"), "note progress persists")
        assert.equal(writes.length, 0)
    })
})

function tourControls({ evaluate }) {
    const active = name => waitFor(() => evaluate(name =>
        [...document.querySelectorAll(`[data-tour="${name}"]`)].some(node => node.classList.contains("driver-active-element")), name), name)
    const click = selector => waitFor(() => evaluate(selector => {
        const node = [...document.querySelectorAll(selector)].find(node => node.checkVisibility() && !node.disabled)
        if (!node) return false
        node.click()
        return true
    }, selector), selector)
    const input = (selector, value) => waitFor(() => evaluate((selector, value) => {
        const node = document.querySelector(selector)
        if (!node || node.disabled) return false
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(node, value)
        node.dispatchEvent(new Event("input", { bubbles: true }))
        return true
    }, selector, value), selector)
    return {
        active, click, input,
        start: async id => { await click('header button[aria-label="Open onboarding"]'); await click(`[data-item-id="${id}"]`) },
        next: () => click(".studydesk-tour .driver-popover-next-btn"),
        tap: async name => { await active(name); await click(`[data-tour="${name}"]`) },
    }
}

test("Onboarding File Catalog uses the file picker, tag and link editors before finishing in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const catalog = dashboardItem(94, "Study files", "catalog", gridRect(0, 0, 4, 3),
        gridRect(0, 0, 4, 3), gridRect(0, 0, 2, 3), "file")
    const { fixture, writes } = editableDashboardFixture([catalog])
    const note = { id: id(1050), type: "note", title: "Optics note", tags: [], created_at: stamp, updated_at: stamp }
    const file = {
        id: id(1051), type: "file", title: "worksheet", filename: "worksheet.pdf",
        tags: [], mime_type: "application/pdf", size: 12, created_at: stamp, updated_at: stamp,
    }
    let uploaded = false
    let completed = []
    let links = []
    fixture.libraryResponse = (send, url) => send({
        items: url.searchParams.get("collections") === "files" ? (uploaded ? [file] : []) : [note],
        has_more: false, next_cursor: null,
    })
    fixture.shortcutResponse = (send, route) => {
        if (route === "/auth/onboarding") send({ skipped: true, completed })
        else if (route === "/auth/onboarding/complete") {
            completed = ["file_catalog"]
            send({ skipped: true, completed })
        } else if (route === `/files/${file.id}/preview`) send(null, 200, { "Content-Type": "application/pdf" })
        else if (route === `/files/${file.id}`) send(file)
        else if (route === `/links/file/${file.id}`) send(links)
        else if (route === "/links/items") send([note])
        else return false
        return true
    }
    const middleware = (req, res, next) => {
        const route = new URL(req.url, "http://fixture").pathname
        const upload = req.method === "POST" && route === "/fixture-api/files/"
        const metadata = req.method === "PATCH" && route === `/fixture-api/files/${file.id}`
        const link = req.method === "POST" && route === "/fixture-api/links/"
        if (!upload && !metadata && !link) return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            if (upload) uploaded = body.includes("worksheet.pdf")
            else if (metadata) Object.assign(file, JSON.parse(body))
            else {
                const payload = JSON.parse(body)
                if (payload.item_b_id === note.id) links = [{ item_type: "note", item_id: note.id, title: note.title, manual: true }]
            }
            res.writeHead(upload || link ? 201 : 200, { "Content-Type": "application/json" })
            res.end(JSON.stringify(link ? { id: id(1052) } : file))
        })
    }
    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const tour = tourControls(browser)
        await command("Page.navigate", { url: libraryUrl })
        await tour.start("file_catalog")
        await tour.active("file-catalog")
        await tour.next()
        await tour.active("library")
        await tour.next()
        await tour.tap("library-add")
        await tour.tap("library-create-file")
        await tour.active("file-picker")
        assert.equal(uploaded, false)
        await evaluate(() => {
            const input = document.querySelector('input[type="file"]')
            const selection = new DataTransfer()
            selection.items.add(new File(["%PDF-1.7"], "worksheet.pdf", { type: "application/pdf" }))
            input.files = selection.files
            input.dispatchEvent(new Event("change", { bubbles: true }))
        })
        await tour.click('[data-tour="file-create"] button[type="submit"]')
        await tour.active("library-open")
        await tour.click(".studydesk-tour .driver-popover-close-btn")
        assert.equal(uploaded, true)
        assert.deepEqual(completed, [])
        await tour.start("file_catalog")
        await tour.active("file-catalog")
        await tour.next()
        await tour.tap("library-open")
        await tour.active("file-preview")
        assert.equal(uploaded, true)
        await tour.next()
        await tour.tap("file-view-switch")
        await tour.active("file-relations")
        await tour.click('[data-tour="file-relations"] [cmdk-item]')
        await tour.input('[data-tour="file-relations"] [cmdk-input]:not([aria-label])', note.title)
        await tour.click(`[data-tour="file-relations"] [cmdk-item][data-value="note-${note.id}"]`)
        await tour.click('[data-slot="dialog-content"] button[type="submit"]')
        await tour.active("catalog-card")
        assert.deepEqual(completed, [])
        assert.equal(file.tags.length, 1)
        assert.equal(links[0].item_id, note.id)
        await tour.next()
        await waitFor(() => completed.includes("file_catalog"), "catalog progress persists")
        assert.equal(writes.length, 0)
    })
})

test("Onboarding Calendar saves an event with its reminder and highlights its occurrence in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const calendar = dashboardItem(94, "Study calendar", "calendar", gridRect(0, 0, 5, 6),
        gridRect(0, 0, 5, 6), gridRect(0, 0, 2, 6), "event")
    const { fixture } = editableDashboardFixture([calendar])
    let event
    let completed = []
    fixture.libraryResponse = send => send({ items: [], has_more: false, next_cursor: null })
    fixture.shortcutResponse = (send, route) => {
        if (route === "/auth/onboarding") send({ skipped: true, completed })
        else if (route === "/auth/onboarding/complete") {
            completed = ["calendar"]
            send({ skipped: true, completed })
        } else if (route === "/events/occurrences") {
            send(event ? [{ ...event, event_id: event.id, end_time: null, occurrence_date: event.start_time.slice(0, 10), is_repeating: false }] : [],
                200, { "X-Has-More": "false" })
        } else if (event && route === `/events/${event.id}`) send(event)
        else return false
        return true
    }
    const middleware = (req, res, next) => {
        if (req.method !== "POST" || req.url !== "/fixture-api/events/") return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            event = { ...JSON.parse(body), id: id(1053), exceptions: [], created_at: stamp, updated_at: stamp }
            res.writeHead(201, { "Content-Type": "application/json" })
            res.end(JSON.stringify({ inserted_id: event.id }))
        })
    }
    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const tour = tourControls(browser)
        await command("Page.navigate", { url: libraryUrl })
        await tour.start("calendar")
        await tour.active("event-calendar")
        await tour.next()
        await tour.tap("listing-add")
        await tour.active("event-fields")
        await tour.next()
        await tour.active("event-create")
        await tour.input('[data-tour="event-create"] input[name="title"]', "Review session")
        const date = await evaluate(() => {
            const now = new Date(Date.now() + 24 * 60 * 60 * 1000)
            return `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`
        })
        await tour.input('[data-tour="event-create"] input[id$="-date"]', date)
        await tour.input('[data-tour="event-create"] input[name="time"]', "14:00")
        await evaluate(() => {
            const select = document.querySelector('[data-tour="event-create"] select[id$="-reminder"]')
            select.value = "15"
            select.dispatchEvent(new Event("change", { bubbles: true }))
        })
        await tour.click('[data-tour="event-create"] button[type="submit"]')
        await tour.active("calendar-navigation")
        assert.deepEqual(event.reminders, [15])
        assert.deepEqual(completed, [])
        if (!await evaluate(id => !!document.querySelector(`[data-tour-events~="${id}"]`), event.id)) {
            const nextMonth = '[data-tour="calendar-navigation"] button[aria-label="Next month"]'
            // Wait for the initial month refresh before moving to the next month on a month boundary.
            if (await evaluate(date => new Date(date).getMonth() !== new Date().getMonth(), event.start_time)) await tour.click(nextMonth)
        }
        await tour.next()
        await tour.active("calendar-day")
        await tour.next()
        await waitFor(() => completed.includes("calendar"), "calendar progress persists")
    })
})

test("Onboarding Quiz saves questions, records a test and assigns its Single View in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const shortcut = dashboardItem(94, "Quiz shortcut", "single", gridRect(0, 0, 2, 1),
        gridRect(0, 0, 2, 1), gridRect(0, 0, 1, 1), "form")
    const { fixture, snapshot } = editableDashboardFixture([shortcut])
    let completed = ["note_table", "note", "file_catalog", "calendar"]
    let form
    let result
    const formId = id(1054)
    const attemptId = id(1055)
    const formPath = "/forms/" + formId
    fixture.libraryResponse = send => send({ items: form ? [form] : [], has_more: false, next_cursor: null })
    fixture.shortcutResponse = (send, route, _url, method) => {
        if (route === "/auth/onboarding") send({ skipped: true, completed })
        else if (route === "/auth/onboarding/complete") {
            completed = [...completed, "quiz"]
            send({ skipped: true, completed })
        } else if (route === formPath) send(form)
        else if (route === "/forms/" && method === "GET") send(form ? [form] : [])
        else if (route === formPath + "/responses") {
            const items = result ? [result] : []
            send({ items, has_more: false, next_cursor: null, results_revision: 0 })
        } else if (route === formPath + "/attempts") {
            const now = Date.now()
            send({
                attempt_id: attemptId, form_id: formId, title: form.title, description: null,
                questions_version: form.questions_version, started_at: new Date(now).toISOString(),
                deadline: null, expires_at: new Date(now + 600000).toISOString(),
                questions: form.questions.map(({ id, title, input_type, options }) => ({ id, title, input_type, options })),
            }, 201)
        } else return false
        return true
    }
    const middleware = (req, res, next) => {
        const path = new URL(req.url, "http://fixture").pathname.slice("/fixture-api".length)
        const create = path === "/forms/" && req.method === "POST"
        const save = path === formPath + "/questions" && req.method === "PUT"
        const submit = path === formPath + `/attempts/${attemptId}/submit` && req.method === "POST"
        if (!create && !save && !submit) return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            const input = JSON.parse(body)
            if (create) form = { ...input, type: "form", id: formId, questions: [],
                questions_version: 1, created_at: stamp, updated_at: stamp }
            if (save) form = { ...form, questions: input.questions, questions_version: 2 }
            if (submit) {
                result = { id: attemptId, form_id: formId, score: 100, earned_points: 1, max_points: 1,
                    finish_time: 2, created_at: stamp, questions: form.questions.map(question => ({
                        ...question, selected_option_ids: input.answers[0].option_ids, earned_points: 1, max_points: 1,
                    })) }
            }
            res.writeHead(save ? 200 : 201, { "Content-Type": "application/json" })
            res.end(JSON.stringify(submit ? result : create ? { inserted_id: formId } : form))
        })
    }
    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const tour = tourControls(browser)
        const ui = dashboardActions(browser)
        await command("Page.navigate", { url: libraryUrl })
        await tour.start("quiz")
        await tour.active("library")
        await tour.next()
        await tour.tap("library-add")
        await tour.tap("library-create-form")
        await tour.active("form-create")
        await tour.input('[data-tour="form-create"] input[name="title"]', "Optics quiz")
        await tour.click('[data-tour="form-create"] button[type="submit"]')
        await tour.active("question-builder")
        await tour.click('[data-tour="question-builder"] button[aria-label="Add question"]')
        await tour.input('[data-tour="question-builder"] li input[placeholder="Question"]', "What is reflected?")
        await tour.input('input[aria-label="Answer 1"]', "Light")
        await tour.input('input[aria-label="Answer 2"]', "Mass")
        await tour.click('[data-tour="question-builder"] input[type="radio"]')
        await ui.click("Save questions", '[data-tour="question-builder"] button')
        await tour.tap("questions-test")
        await tour.tap("test-begin")
        await tour.active("form-test")
        await tour.click('[data-tour="form-test"] fieldset[data-active] input')
        await ui.click("Submit", '[data-tour="form-test"] button')
        await tour.active("form-results")
        assert.ok(result)
        assert.equal(completed.includes("quiz"), false)
        await tour.next()
        await tour.active("form-single")
        await tour.next()
        await tour.tap("single-settings")
        await tour.active("single-picker")
        await tour.input('[data-tour="single-picker"] [cmdk-input]', form.title)
        await tour.click(`[data-tour="single-picker"] [cmdk-item][aria-label="${form.title}"]`)
        await tour.click('[data-slot="dialog-content"] button[type="submit"]')
        await tour.active("form-single")
        assert.equal(await evaluate(() => location.pathname), "/")
        assert.equal(snapshot.items[0].item_id, formId)
        await tour.next()
        await waitFor(() => completed.includes("quiz"), "quiz progress persists")
        await waitFor(() => evaluate(() => !!document.querySelector(".driver-checklist-panel[hidden]")), "completed checklist hides")
    })
})

test("Dashboard creation wizard validates choices and keeps immediate adds across Cancel in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const table = dashboardItem(81, "Study table", "table", gridRect(0, 0, 3, 2),
        gridRect(0, 0, 3, 2), gridRect(0, 0, 2, 2))
    const { fixture, snapshot, writes, rotateVersions } = editableDashboardFixture([table])
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const buttons = ui.dialog + " button"
        const choose = label => ui.click(label, buttons)
        const cards = group => evaluate(group => [...document.querySelectorAll('[aria-label="' + group + '"] button')]
            .map(button => [button.textContent.trim(), button.getAttribute("aria-pressed")]), group)
        const closed = () => waitFor(() => evaluate(() => !document.querySelector('[role=dialog]')), "wizard closed")
        await ui.viewport(320, 480)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.click("Edit dashboard")
        await ui.click("Add container")
        await ui.text("Choose an item type")
        assert.deepEqual(await cards("Item type"), [["Event", "false"], ["Note", "false"], ["File", "false"], ["Quiz", "false"]])
        const changeLanguage = language => evaluate(async language => {
            const { i18n } = window.reliabilitySession
            await i18n.changeLanguage(language)
        }, language)
        await changeLanguage("cs")
        await ui.text("Vybrat typ položky")
        assert.deepEqual(await cards("Typ položky"), [["Událost", "false"], ["Poznámka", "false"], ["Soubor", "false"], ["Kvíz", "false"]])
        await changeLanguage("en")
        await ui.text("Choose an item type")
        assert.equal(await evaluate(() => document.querySelector('[role=dialog] button[type=submit]') === null), true)
        await waitFor(() => evaluate(() => {
            const note = [...document.querySelectorAll('[aria-label="Item type"] button')]
                .find(button => button.textContent.trim() === "Note")
            note?.focus()
            return !!note && document.activeElement === note
        }), "focus the Note card")
        const enter = { code: "Enter", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
        await command("Input.dispatchKeyEvent", { ...enter, type: "keyDown", text: "\r" })
        await command("Input.dispatchKeyEvent", { ...enter, type: "keyUp" })
        await ui.text("Choose a view type")
        await waitFor(() => evaluate(() => document.activeElement?.textContent.trim() === "Choose a view type"),
            "keyboard selection advances and focuses the view step")
        assert.deepEqual(await cards("View type"), [["Table", "false"], ["Catalog", "false"], ["Single", "false"]])
        await choose("Catalog")
        await ui.text("Finish up")
        await choose("Back")
        assert.ok((await cards("View type")).some(([view, pressed]) => view === "Catalog" && pressed === "true"))
        await choose("Back")
        assert.ok((await cards("Item type")).some(([type, pressed]) => type === "Note" && pressed === "true"))
        await choose("Event")
        assert.deepEqual(await cards("View type"), [["Calendar", "false"], ["Single", "false"]])
        await choose("Calendar")
        await ui.input("Container title", "   ")
        assert.equal(await evaluate(() => document.querySelector('[role=dialog] button[type=submit]').disabled), true)
        await ui.input("Container title", "  Events calendar  ")
        await ui.input("Search tags", "Late tag")
        await ui.click("Late tag", ui.dialog + " [role=option]")
        await choose("Back")
        assert.ok((await cards("View type")).some(([view, pressed]) => view === "Calendar" && pressed === "true"))
        await choose("Calendar")
        await waitFor(() => evaluate(() => !!document.querySelector('[role=dialog] button[aria-label="Remove Late tag"]')),
            "selected tag survives Back")
        for (const [width, height] of [[320, 480], [760, 600], [1250, 800], [320, 480]]) {
            await ui.viewport(width, height)
            await waitFor(() => evaluate((width, height) => {
                const dialog = document.querySelector("[role=dialog]")
                const footer = dialog.querySelector('[data-slot="dialog-footer"]')
                const box = dialog.getBoundingClientRect()
                const controls = footer.getBoundingClientRect()
                const body = footer.previousElementSibling
                return box.left >= 0 && box.right <= width && controls.bottom <= height &&
                    body.scrollWidth <= body.clientWidth && controls.top >= body.getBoundingClientRect().bottom - 1
            }, width, height), "wizard fits viewport " + width)
        }
        rotateVersions(["tablet"])
        await choose("Finish")
        await ui.toast("The dashboard layout changed. Reload before retrying.")
        assert.equal(await evaluate(() => document.querySelector('[role=dialog] input[maxlength="150"]').value), "  Events calendar  ")
        assert.equal(writes.length, 1)
        const retryVersions = { ...snapshot.layout_versions }
        fixture.addWrite = (_res, send, next) => send({
            code: "container_create_unconfirmed",
            detail: 'Could not confirm container creation. Reload before retrying (ID: ' + next.id + ').',
        }, 503)
        // The editor's synchronous guard covers two submits in the same event loop turn.
        await evaluate(() => {
            const form = document.querySelector("[role=dialog] form")
            form.requestSubmit()
            form.requestSubmit()
        })
        await ui.toast("Container added")
        await closed()
        await waitFor(() => evaluate(() => {
            const controls = [...document.querySelectorAll('[aria-label="Dashboard editing controls"] button')]
            return controls.length === 3 && controls.every(button => {
                const { x, y, width, height } = button.getBoundingClientRect()
                return document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button") === button
            })
        }), "dock controls reachable after finishing creation")
        assert.equal(writes.length, 2)
        assert.deepEqual(writes[1].input.expected_versions, retryVersions)
        assert.deepEqual(Object.keys(writes[1].input.layout).sort(), ["desktop", "mobile", "tablet"])
        assert.deepEqual(snapshot.items[1].filter_tags, [id(33)])
        assert.equal(snapshot.items[1].filter_match, "any")
        assert.equal(snapshot.items[1].title, "Events calendar")

        await ui.click("Add container")
        await choose("Exit")
        await closed()
        assert.equal(writes.length, 2)
        await waitFor(() => evaluate(() => document.activeElement?.textContent.trim() === "Add container"), "focus returns to Add")
        await ui.click("Add container")
        await choose("File")
        await choose("Catalog")
        await ui.input("Container title", "Draft catalog title")
        await ui.input("Search tags", "Late tag")
        await ui.click("Late tag", ui.dialog + " [role=option]")
        await choose("Back")
        assert.equal(await evaluate(() => document.querySelector('[role=dialog] input') === null), true)
        assert.equal(writes.length, 2)
        let finishSingle
        fixture.addWrite = (_res, send, next) => { finishSingle = () => send(next, 201) }
        await choose("Single")
        await waitFor(() => finishSingle, "Single selection sends the create request directly")
        await ui.text("Adding…")
        assert.equal(await evaluate(() => document.querySelector('[role=dialog] button[type=submit]') === null), true)
        finishSingle()
        await closed()
        await ui.click("Cancel", "[aria-label='Dashboard editing controls'] button")
        await ui.text("File shortcut")
        assert.deepEqual(snapshot.items.map(({ title, type, view }) => [title, type, view]), [
            ["Study table", "note", "table"], ["Events calendar", "event", "calendar"], ["File shortcut", "file", "single"],
        ])
        assert.equal(snapshot.items[2].item_id, null)
        assert.deepEqual(snapshot.items[2].filter_tags, [])
        assert.equal(await evaluate(() => !!document.querySelector('[aria-label="Settings for Events calendar"], [aria-label="Settings for Study table"]')), false)
        assert.equal(await evaluate(() => document.querySelector('[aria-label="Settings for File shortcut"]')
            ?.classList.contains("border-border")), true)

        fixture.otherItems = Array.from({ length: 30 }, (_, index) =>
            dashboardItem(100 + index, "Bob " + index, "single", gridRect(0, index), gridRect(0, index), gridRect(0, index)))
        fixture.owner = "bob"
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "verified")
        await ui.click("Edit dashboard")
        await ui.text("30-container limit")
        assert.equal(await evaluate(() => [...document.querySelectorAll("[data-dashboard-scroll] button")]
            .find(button => button.textContent.trim() === "Add container").disabled), true)
    })
})

test("Dashboard confirmed removal stays saved across Cancel in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const tile = dashboardItem(82, "Study shortcut", "single", gridRect(0, 0), gridRect(0, 0), gridRect(0, 0))
    const { fixture, snapshot, writes } = editableDashboardFixture([tile])
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const ui = dashboardActions(browser)
        await browser.command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.click("Edit dashboard")
        await ui.click("Remove Study shortcut")
        await ui.text("Its displayed items will be kept.")
        await ui.click("Remove container", ui.dialog + " button")
        await ui.toast("Container removed")
        await ui.click("Cancel", "[aria-label='Dashboard editing controls'] button")
        await ui.text("Add your first container")
        assert.deepEqual(snapshot.items, [])
        assert.deepEqual(writes, [{ method: "DELETE", route: "/containers/" + tile.id, input: null }])
    })
})

test("Dashboard inline renames save from the dock and recover independently of filters in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const table = dashboardItem(81, "Study table", "table", gridRect(0, 0, 4, 3),
        gridRect(0, 0, 4, 3), gridRect(0, 0, 2, 3))
    const catalog = dashboardItem(82, "Study catalog", "catalog", gridRect(0, 3, 4, 3),
        gridRect(0, 3, 4, 3), gridRect(0, 3, 2, 3))
    const calendar = dashboardItem(83, "Study calendar", "calendar", gridRect(0, 6, 4, 4),
        gridRect(0, 6, 4, 4), gridRect(0, 6, 2, 4), "event")
    const single = dashboardItem(84, "Study shortcut", "single", gridRect(0, 10), gridRect(0, 10), gridRect(0, 10))
    const { fixture, snapshot, writes } = editableDashboardFixture([table, catalog, calendar, single])
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const dock = "[aria-label='Dashboard editing controls'] button"
        const tile = item => '[data-container-id="' + item.id + '"]'
        const rename = (item, value, title = item.title) => ui.input("Container title for " + title, value, tile(item))
        const titleValue = (item, value) => waitFor(() => evaluate((selector, value) =>
            document.querySelector(selector + ' input[aria-label^="Container title for"]')?.value === value, tile(item), value), value)
        const checkSingleControls = async () => {
            assert.deepEqual(await evaluate(selector => {
                const shortcut = document.querySelector(selector)
                return [
                    !!shortcut.querySelector("input"),
                    !!shortcut.querySelector("[data-dashboard-grip]"),
                    !!shortcut.querySelector('[aria-label="Remove Study shortcut"]'),
                ]
            }, tile(single)), [false, true, true])
        }
        await ui.viewport(320)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.click("Edit dashboard")
        await rename(table, "   ")
        await ui.text("Enter a title for each container before saving.")
        assert.equal(await evaluate(selector => [...document.querySelectorAll(selector)].find(button => button.textContent === "Save").disabled,
            dock), true)
        await rename(table, "Discarded title")
        await ui.input("Search Study table", "Persistent filter preview", tile(table))
        assert.equal(writes.length, 0)
        await ui.click("Cancel", dock)
        await ui.click("Save filters", tile(table) + " button")
        await waitFor(() => snapshot.items[0].filter_query === "Persistent filter preview", "filter saved independently")
        assert.deepEqual(writes[0].input, { filter_query: "Persistent filter preview" })

        await ui.click("Edit dashboard")
        await rename(table, "  Updated table  ")
        await rename(catalog, "Updated catalog")
        await checkSingleControls()
        await ui.viewport(760)
        await ui.breakpoint("tablet")
        await titleValue(table, "  Updated table  ")
        await checkSingleControls()
        await ui.viewport(1250)
        await ui.breakpoint("desktop")
        await titleValue(catalog, "Updated catalog")
        await checkSingleControls()
        await ui.viewport(320)
        await ui.breakpoint("mobile")
        await evaluate(selector => document.querySelector(selector + " [data-dashboard-grip]").focus(), tile(single))
        await ui.key("ArrowRight", 39)
        const moved = await ui.xAt(1, 2)
        await ui.coordinate(single.id, moved, 1000)
        await ui.input("Search Study table", "Still only a draft", tile(table))
        fixture.settingsWrite = (_res, send, item, input) => {
            Object.assign(item, input)
            if (item.id !== catalog.id) return send(item)
            fixture.settingsReadError = true
            return send({ detail: "The settings acknowledgment was lost." }, 503)
        }
        await ui.click("Save", dock)
        await ui.text("Could not verify the title change.")
        assert.deepEqual(writes.slice(1).map(write => write.input), [{ title: "Updated table" }, { title: "Updated catalog" }])
        assert.equal(snapshot.items[3].layout.mobile.x, 0)
        fixture.settingsReadError = false
        fixture.settingsWrite = null
        await ui.click("Check saved title")
        await ui.toast("Container title saved")
        assert.equal(writes.length, 3)
        await rename(calendar, "Study schedule")
        await ui.click("Save", dock)
        await ui.toast("Dashboard changes saved")
        assert.deepEqual(writes[3].input, { title: "Study schedule" })
        assert.equal(writes[4].route, "/containers/layout")
        assert.equal(snapshot.items[3].layout.mobile.x, 1)
        assert.equal(snapshot.items[0].filter_query, "Persistent filter preview")
        await ui.click("Cancel", tile(table) + " button")

        await ui.click("Edit dashboard")
        await rename(calendar, "Updated calendar", "Study schedule")
        snapshot.items[2].title = "Title saved in another session"
        await ui.click("Save", dock)
        await ui.toast("The saved settings changed. Review your draft before saving again.")
        assert.equal(writes.length, 5)
        await titleValue(calendar, "Updated calendar")
        await ui.click("Save", dock)
        await ui.toast("Container titles saved")
        assert.deepEqual(writes[5].input, { title: "Updated calendar" })
        assert.deepEqual(snapshot.items.map(item => item.title), ["Updated table", "Updated catalog", "Updated calendar", "Study shortcut"])

        let privateWrite
        fixture.settingsWrite = (res, send, item, input) => {
            privateWrite = { closed: false, release: () => send({ ...item, ...input }) }
            res.once("close", () => { privateWrite.closed = true })
        }
        await ui.click("Edit dashboard")
        await rename(table, "Private draft", "Updated table")
        await ui.click("Save", dock)
        await waitFor(() => privateWrite, "one pending title write")
        fixture.owner = "bob"
        fixture.otherItems = [dashboardItem(96, "Other account shortcut", "single", gridRect(0, 0), gridRect(0, 0), gridRect(0, 0))]
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "verified")
        await waitFor(() => privateWrite.closed, "session-scoped write cancelled")
        privateWrite.release()
        await ui.text("Other account shortcut")
        assert.equal(await evaluate(() => !!document.querySelector('input[value="Private draft"]')), false)
        assert.equal(writes.filter(write => write.input?.title === "Private draft").length, 1)
    })
})

test("Dashboard table previews filters, saves current text and verifies deleted draft tags in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const table = dashboardItem(83, "Research table", "table", gridRect(0, 0, 3, 3),
        gridRect(0, 0, 3, 3), gridRect(0, 0, 2, 3))
    table.filter_tags = [id(1)]
    table.filter_match = "any"
    const { fixture, snapshot, writes } = editableDashboardFixture([table])
    const reads = []
    fixture.libraryResponse = (send, url) => {
        const q = url.searchParams.get("q") ?? ""
        reads.push(Object.fromEntries(url.searchParams))
        return send({ items: [{ id: id(230), title: q || "Baseline row", type: "note", tags: [] }], has_more: false })
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const tableSelector = `[data-container-id="${table.id}"]`
        const tagChoice = name => waitFor(() => evaluate(name => {
            const option = [...document.querySelectorAll('[role=dialog] [role=option]')].find(item => item.textContent.startsWith(name))
            if (!option) return false
            option.click()
            return true
        }, name), name)
        const row = value => waitFor(() => evaluate((selector, value) =>
            document.querySelector(selector + " [data-table-rows]")?.textContent.includes(value), tableSelector, value), value)
        const textInput = (value, saveNow = false) => evaluate(async (selector, value, saveNow) => {
            const tile = document.querySelector(selector)
            const field = tile.querySelector('input[aria-label="Search Research table"]')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, value)
            field.dispatchEvent(new Event("input", { bubbles: true }))
            if (saveNow) {
                await new Promise(resolve => requestAnimationFrame(resolve))
                ;[...tile.querySelectorAll("button")].find(button => button.textContent === "Save filters").click()
            }
        }, tableSelector, value, saveNow)
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await row("Baseline row")
        await textInput("Preview result")
        await row("Preview result")
        assert.equal(writes.length, 0)
        await ui.click("Cancel", tableSelector + " button")
        await row("Baseline row")
        let queriedBeforePatch
        fixture.settingsWrite = (_res, send, item, input) => {
            queriedBeforePatch = reads.some(read => read.q === "Latest text")
            return send(Object.assign(item, input))
        }
        await textInput("Latest text", true)
        await waitFor(() => snapshot.items[0].filter_query === "Latest text", "raw search saved")
        assert.equal(queriedBeforePatch, false)
        assert.equal(writes[0].input.filter_query, "Latest text")
        await row("Latest text")
        await ui.click("Sort by tags", tableSelector + " button")
        await waitFor(() => reads.some(read => read.sort === "tags" && read.order === "asc"), "server tag sort")
        assert.equal(await evaluate(selector => !!document.querySelector(selector + ' [aria-label^="Settings for"]'), tableSelector), false)
        await ui.filterTags(tableSelector)
        await ui.input("Search tags", "Late tag")
        await tagChoice("Late tag")
        await ui.click("Close", ui.dialog + " button")
        for (const [match, label] of [["all", "All selected tags"], ["exact", "Exactly selected tags"]]) {
            await ui.filterOption(tableSelector, "Filter mode", label)
            await waitFor(() => reads.some(read => read.match === match), match + " query")
        }
        await textInput("Keep this search")
        await row("Keep this search")
        fixture.tagLookupResponse = send => send({ detail: "Lookup unavailable" }, 503)
        await ui.click("Save filters", tableSelector + " button")
        await ui.text("Could not verify the filter tags.")
        assert.equal(writes.length, 1)

        // The saved tag and the draft-only tag disappear since the last lookup.
        fixture.tags = fixture.tags.filter(tag => ![id(1), id(33)].includes(tag.id))
        Object.assign(snapshot.items[0], { filter_tags: [], filter_match: null })
        fixture.tagLookupResponse = undefined
        await ui.click("Save filters", tableSelector + " button")
        await row("Keep this search")
        await waitFor(() => writes.length === 2, "tag-safe patch")
        assert.deepEqual(writes[1].input, { filter_query: "Keep this search", sort: "tags", order: "asc" })
        await ui.filterOption(tableSelector, "Filter mode", "No tag restriction", false)
        await ui.filterTags(tableSelector)
        await ui.input("Search tags", "Topic 0")
        await tagChoice("Topic 0")
        await ui.click("Close", ui.dialog + " button")
        await textInput("Retained after race")
        fixture.settingsWrite = (_res, send, item, input) => {
            if (input.filter_tags?.includes(id(3))) {
                fixture.tags = fixture.tags.filter(tag => tag.id !== id(3))
                return send({ detail: "Invalid tag ids" }, 400)
            }
            return send(Object.assign(item, input))
        }
        await ui.click("Save filters", tableSelector + " button")
        await ui.text("Filter tags changed while saving.")
        await ui.click("Save filters", tableSelector + " button")
        await waitFor(() => snapshot.items[0].filter_query === "Retained after race", "safe retry after deletion race")
        assert.deepEqual(writes.at(-1).input, { filter_query: "Retained after race" })
    })
})

test("Dashboard tables keep paging, scroll and selection across widths and seed item modals in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const make = (number, title, type, y, tag) => ({
        ...dashboardItem(number, title, "table", gridRect(0, y, 4, 3), gridRect(0, y, 3, 3),
            gridRect(0, y, 2, 3), type),
        filter_tags: [id(tag)], filter_match: "any",
    })
    const first = make(84, "First notes", "note", 0, 1)
    const second = make(85, "Other notes", "note", 4, 2)
    const files = make(86, "Files table", "file", 7, 1)
    const forms = make(87, "Forms table", "form", 10, 1)
    const { fixture } = editableDashboardFixture([first, second, files, forms])
    const reads = []
    const rows = Array.from({ length: 42 }, (_, index) => ({
        type: "note", id: id(300 + index), title: "Long title for a note in the first table " + index,
        tags: [1, 3, 4, 5].map(id),
    }))
    fixture.libraryResponse = (send, url) => {
        const cursor = Number(url.searchParams.get("cursor") ?? 0)
        const collection = url.searchParams.get("collections")
        const tags = url.searchParams.getAll("tags")
        reads.push({ cursor, collection, tags })
        const items = collection === "notes" && tags.includes(id(1)) ? rows
            : [{ id: id(900), title: "Independent row", type: collection === "files" ? "file" : collection === "forms" ? "form" : "note", tags }]
        const has_more = items.length > cursor + 30
        return send({ items: items.slice(cursor, cursor + 30), has_more, next_cursor: has_more ? String(cursor + 30) : null })
    }
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const selector = `[data-container-id="${first.id}"]`
        const other = `[data-container-id="${second.id}"]`
        const within = (value, tile = selector) => waitFor(() => evaluate((tile, value) =>
            document.querySelector(tile)?.textContent.includes(value), tile, value), value)
        const visibleTagCount = () => evaluate(selector => {
            const row = document.querySelector(selector + " [data-table-rows] [role=row]")
            return [...(row?.querySelectorAll("[data-table-tag]") ?? [])]
                .filter(element => getComputedStyle(element).display !== "none").length
        }, selector)
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await within("30 loaded")
        await within("Independent row", other)
        await waitFor(async () => await visibleTagCount() === 2, "two visible tag badges")
        await ui.click("Select all loaded items", selector + " [role=checkbox]")
        await within("30 selected")
        await within("0 selected", other)
        await evaluate(selector => {
            const area = document.querySelector(selector + " [data-table-rows]")
            area.scrollTop = area.scrollHeight
        }, selector)
        await within("42 selected")
        assert.equal(reads.filter(read => read.cursor && read.tags.includes(id(2))).length, 0)
        const previous = await evaluate(selector => {
            const root = document.querySelector(selector + " [data-table-rows]")
            root.scrollTop = 500
            return root.scrollTop
        }, selector)
        await ui.viewport(340)
        await ui.breakpoint("mobile")
        await within("42 selected")
        assert.ok(await ui.headerAddAtRight(selector, `Add item to ${first.title}`), "mobile table header add is right-aligned")
        await waitFor(async () => await visibleTagCount() === 1, "one visible tag badge")
        assert.ok(await evaluate(selector => document.querySelector(selector + " [data-table-rows]").scrollTop, selector) >= previous - 2)
        await ui.viewport(1800)
        await ui.breakpoint("desktop")
        await waitFor(async () => await visibleTagCount() === 3, "three visible tag badges")
        await within("42 selected")
        assert.ok(await ui.headerAddAtRight(selector, `Add item to ${first.title}`), "desktop table header add is right-aligned")
        await ui.click("Edit dashboard")
        await ui.drag(first.id, first.id, { resize: true, deltaY: 100 })
        await waitFor(() => evaluate(selector => Math.round(document.querySelector(selector).getBoundingClientRect().height) === 388,
            selector), "table resized")
        await within("42 selected")
        await ui.click("Cancel", "[data-dashboard-scroll] button")

        const dark = await evaluate(selector => getComputedStyle(document.querySelector(selector + " article")).backgroundColor, selector)
        await ui.click("Toggle theme", "header button")
        await ui.click("Light", '[role="menuitem"]')
        await waitFor(() => evaluate(selector => document.documentElement.classList.contains("light") &&
            !!document.querySelector(selector + " [data-table-rows]"), selector), "table in light theme")
        assert.notEqual(await evaluate(selector => getComputedStyle(document.querySelector(selector + " article")).backgroundColor, selector),
            dark)

        for (const tile of [first, files, forms]) {
            await ui.click(`Add item to ${tile.title}`, `[data-container-id="${tile.id}"] header button`)
            const controls = ui.dialog + " button"
            await waitFor(() => evaluate(dialog => !!document.querySelector(dialog + ' button[aria-label^="Remove Twin"]'), ui.dialog),
                "editable preselected tag")
            await ui.click("Cancel", controls)
        }
        assert.ok(reads.some(read => read.collection === "files") && reads.some(read => read.collection === "forms"))
    })
})

test("Dashboard catalogs keep independent pages and anchor cards across widths in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const make = (number, title, type, y, tag) => ({
        ...dashboardItem(number, title, "catalog", gridRect(0, y, type === "note" ? 8 : 2, 2),
            gridRect(0, y, type === "note" ? 4 : 2, 2), gridRect(0, y, 2, 2), type),
        filter_tags: [id(tag)], filter_match: "any",
    })
    const notes = make(88, "Note cards", "note", 0, 1)
    const files = make(89, "File cards", "file", 3, 2)
    const forms = make(90, "Form cards", "form", 6, 1)
    const { fixture } = editableDashboardFixture([notes, files, forms])
    const reads = []
    const firstTitle = "A very long note title that needs to be truncated inside the card"
    const notesPage = Array.from({ length: 42 }, (_, index) => ({
        type: "note", id: id(300 + index), title: index ? "Research note " + index : firstTitle,
        tags: [1, 3, 4, 5].map(id), content: "Do not show this note body in the catalog",
        description: index === 1 ? "   " : index === 4 ? "Existing description" : null,
    }))
    fixture.libraryResponse = (send, url) => {
        const { collections, cursor, include_description } = Object.fromEntries(url.searchParams)
        const tags = url.searchParams.getAll("tags")
        reads.push({ collections, cursor, include_description, tags })
        const items = collections === "notes" ? notesPage : [{
            id: id(collections === "files" ? 600 : 601),
            title: collections === "files" ? "Independent file" : "Independent form",
            type: collections === "files" ? "file" : "form", tags,
        }]
        const offset = Number(cursor ?? 0)
        const has_more = items.length > offset + 30
        return send({ items: items.slice(offset, offset + 30), has_more, next_cursor: has_more ? String(offset + 30) : null })
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const tile = `[data-container-id="${notes.id}"]`
        const area = tile + " [data-catalog-scroll]"
        const count = total => waitFor(() => evaluate((area, total) =>
            document.querySelectorAll(area + " [data-catalog-card]").length === total, area, total), total + " cards")
        const cardMetrics = () => evaluate(area => {
            const cards = [...document.querySelectorAll(area + " [data-catalog-card]")]
            if (!cards.length) return null
            const bounds = cards[0].getBoundingClientRect()
            const visible = selector => [...cards[0].querySelectorAll(selector)]
                .filter(badge => getComputedStyle(badge).display !== "none")
            return {
                columns: cards.filter(card => card.getBoundingClientRect().top === bounds.top).length,
                width: bounds.width, tags: visible("[data-catalog-tag]").length,
                overflow: visible("[data-catalog-overflow]").map(badge => badge.textContent),
            }
        }, area)
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await count(30)
        await ui.text("Independent file")
        await ui.text("Independent form")
        assert.ok((await cardMetrics()).columns > 3)
        assert.deepEqual(await evaluate(area => [...document.querySelectorAll(area + " [data-catalog-description]")]
            .map(element => element.textContent.trim()), area), ["Existing description"])
        assert.equal(await evaluate(area => document.querySelector(area).textContent.includes("Do not show this note body"), area), false)
        assert.equal(await evaluate(tile => document.querySelectorAll(tile + " [role=checkbox]").length, tile), 0)
        await ui.click("Open note " + firstTitle, tile + " button")
        await waitFor(() => fixture.details.length === 1, "shared item modal read")
        assert.ok(fixture.requests.some(request => request.route === "/notes/" + id(300)))
        fixture.details[0].release()
        await ui.text("alice private content")
        await ui.click("Close", ui.dialog + " button")
        await evaluate(area => {
            const viewport = document.querySelector(area)
            viewport.scrollTop = viewport.scrollHeight
        }, area)
        await count(42)
        const anchor = await evaluate(async area => {
            const viewport = document.querySelector(area)
            const card = viewport.querySelectorAll("[data-catalog-card]")[16]
            const top = viewport.getBoundingClientRect().top
            viewport.scrollTop += card.getBoundingClientRect().top - top + 12
            // Let the scroll handler record the first visible card before reflow.
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            const first = [...viewport.querySelectorAll("[data-catalog-card]")]
                .find(card => card.getBoundingClientRect().bottom > top)
            return { key: first.dataset.catalogCard, offset: first.getBoundingClientRect().top - top }
        }, area)
        const anchored = () => waitFor(() => evaluate((area, anchor) => {
            const viewport = document.querySelector(area)
            const card = viewport?.querySelector('[data-catalog-card="' + anchor.key + '"]')
            return card && Math.abs(card.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset) <= 2
        }, area, anchor), "the same catalog card at the saved scroll offset")

        const columns = (await cardMetrics()).columns
        await ui.viewport(1680)
        await waitFor(async () => (await cardMetrics())?.columns > columns, "desktop columns reflow")
        await anchored()
        await ui.viewport(800)
        await ui.breakpoint("tablet")
        await anchored()
        await ui.viewport(345)
        await ui.breakpoint("mobile")
        await anchored()
        await count(42)
        assert.deepEqual(reads.filter(read => read.cursor).map(read => [read.collections, read.cursor]), [["notes", "30"]])
        assert.ok(reads.every(read => read.include_description === "true"))
        assert.deepEqual(reads.find(read => read.collections === "files").tags, [id(2)])
        assert.equal(fixture.requests.filter(request => request.route.startsWith("/notes/")).length, 1)

        for (const [width, tags] of [[270, 2], [345, 3], [425, 1]]) {
            await ui.viewport(width)
            const metrics = await waitFor(async () => {
                const result = await cardMetrics()
                const allowed = result?.width >= 256 ? 3 : result?.width >= 184 ? 2 : 1
                return result?.tags === tags && allowed === tags ? result : false
            }, tags + " tags at viewport width " + width)
            assert.deepEqual(metrics.overflow, ["+" + (4 - tags)])
        }
        await ui.viewport(345)
        await ui.breakpoint("mobile")
        assert.ok(await ui.headerAddAtRight(tile, `Add item to ${notes.title}`), "catalog header add is right-aligned")
        assert.ok(await evaluate(tile => {
            const scroll = document.querySelector(tile + " [data-catalog-scroll]")
            return scroll.clientHeight > 0 && scroll.scrollHeight > scroll.clientHeight
        }, tile))
        const cardBackground = () => evaluate(area =>
            getComputedStyle(document.querySelector(area + " [data-catalog-card] button")).backgroundColor, area)
        const dark = await cardBackground()
        await ui.click("Toggle theme", "header button")
        await ui.click("Light", '[role="menuitem"]')
        await waitFor(async () => await cardBackground() !== dark, "light catalog cards")
        for (const item of [notes, files, forms]) {
            await ui.click("Add item to " + item.title)
            await waitFor(() => evaluate(dialog => !!document.querySelector(dialog + ' button[aria-label^="Remove Twin"]'),
                ui.dialog), "editable preselected tag in " + item.title)
            await ui.click("Cancel", ui.dialog + " button")
        }
    })
})

test("Dashboard catalogs reuse safe filter drafts and refresh catalogs, tables and Library on creation in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const make = (number, title, view, y, tag) => ({
        ...dashboardItem(number, title, view, gridRect(0, y, 4, 3), gridRect(0, y, 4, 3), gridRect(0, y, 2, 3)),
        filter_tags: [id(tag)], filter_match: "any",
    })
    const first = make(91, "Research cards", "catalog", 0, 1)
    const second = make(92, "More cards", "catalog", 3, 2)
    const table = make(93, "Research rows", "table", 6, 2)
    const { fixture, snapshot, writes } = editableDashboardFixture([first, second, table])
    const reads = []
    let creation
    let created
    fixture.libraryResponse = (send, url) => {
        const params = Object.fromEntries(url.searchParams)
        reads.push(params)
        const title = params.q || "Baseline listing"
        const items = [{ id: id(605), type: "note", title, tags: [id(1)] }]
        if (created && (!params.q || created.title.includes(params.q)) &&
            url.searchParams.getAll("tags").every(tag => created.tags.includes(tag))) items.unshift(created)
        return send({ items, has_more: false })
    }
    const middleware = (req, res, next) => {
        if (req.method !== "POST" || req.url !== "/fixture-api/notes/") return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", data => { body += data })
        req.on("end", () => {
            creation = JSON.parse(body)
            created = { ...creation, id: id(606), type: "note" }
            res.writeHead(201, { "Content-Type": "application/json" })
            res.end(JSON.stringify({ inserted_id: created.id }))
        })
    }
    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const selector = item => `[data-container-id="${item.id}"]`
        const listed = (item, title) => waitFor(() => evaluate((selector, title) =>
            document.querySelector(selector + " [data-listing-scroll]")?.textContent.includes(title),
        selector(item), title), title + " in " + item.title)
        const search = (value, saveNow = false) => evaluate(async (selector, value, saveNow) => {
            const tile = document.querySelector(selector)
            const input = tile.querySelector('input[aria-label="Search Research cards"]')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value)
            input.dispatchEvent(new Event("input", { bubbles: true }))
            if (saveNow) {
                await new Promise(resolve => requestAnimationFrame(resolve))
                ;[...tile.querySelectorAll("button")].find(button => button.textContent === "Save filters").click()
            }
        }, selector(first), value, saveNow)
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await listed(first, "Baseline listing")
        await listed(second, "Baseline listing")
        await search("Draft preview")
        await listed(first, "Draft preview")
        await listed(second, "Baseline listing")
        assert.equal(writes.length, 0)
        await ui.click("Cancel", selector(first) + " button")
        await listed(first, "Baseline listing")
        let queriedBeforePatch
        fixture.settingsWrite = (_res, send, item, input) => {
            queriedBeforePatch = reads.some(read => read.q === "Latest text")
            return send(Object.assign(item, input))
        }
        await search("Latest text", true)
        await waitFor(() => snapshot.items[0].filter_query === "Latest text", "raw catalog search saved")
        assert.equal(queriedBeforePatch, false)
        await listed(first, "Latest text")
        assert.equal(await evaluate(selector => !!document.querySelector(selector + ' [aria-label^="Settings for"]'), selector(first)), false)
        await ui.filterOption(selector(first), "Sort by", "Tags")
        await ui.filterOption(selector(first), "Sort order", "Ascending")
        await waitFor(() => reads.some(read => read.sort === "tags" && read.order === "asc" &&
            read.include_description === "true"), "catalog tag sort")

        await ui.filterTags(selector(first))
        await ui.input("Search tags", "Late tag")
        await waitFor(() => evaluate(() => {
            const option = [...document.querySelectorAll('[role=dialog] [role=option]')]
                .find(option => option.textContent.startsWith("Late tag"))
            if (!option) return false
            option.click()
            return true
        }), "select draft tag")
        await ui.click("Close", ui.dialog + " button")
        await ui.filterOption(selector(first), "Filter mode", "Exactly selected tags")
        await waitFor(() => reads.some(read => read.match === "exact" && read.include_description === "true"), "catalog exact match")
        fixture.tags = fixture.tags.filter(tag => ![id(1), id(33)].includes(tag.id))
        Object.assign(snapshot.items[0], { filter_tags: [], filter_match: null })
        await search("")
        await ui.click("Save filters", selector(first) + " button")
        await waitFor(() => writes.length === 2, "tag-safe catalog settings patch")
        assert.deepEqual(writes.at(-1).input, { filter_query: "", sort: "tags", order: "asc" })
        await listed(first, "Baseline listing")
        await ui.click("Add item to More cards")
        await waitFor(() => evaluate(dialog => !!document.querySelector(dialog + ' button[aria-label^="Remove Twin"]'),
            ui.dialog), "preselected creation tag")
        await waitFor(() => evaluate(() => {
            const title = document.querySelector("#create-note-title")
            const content = document.querySelector('#create-note-content [contenteditable="true"]')
            if (!title || !content) return false
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(title, "Created from catalog")
            title.dispatchEvent(new Event("input", { bubbles: true }))
            content.focus()
            document.execCommand("insertText", false, "Fixture content")
            return true
        }), "fill the shared note modal")
        await ui.click("Create", ui.dialog + " button")
        await listed(first, "Created from catalog")
        await listed(second, "Created from catalog")
        await listed(table, "Created from catalog")
        assert.deepEqual(creation.tags, [id(2)])
        assert.equal(creation.content, "Fixture content")
        assert.ok(reads.some(read => read.collections === "notes" && !read.include_description))
        await waitFor(() => evaluate(() => {
            const link = document.querySelector('a[href="/library"]')
            if (!link || document.querySelector("[role=dialog]")) return false
            link.click()
            return true
        }), "open the Library")
        await ui.text("Created from catalog")
    })
})

test("Dashboard table reuses bulk actions and refreshes the other table and Library in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const make = (number, title, y) => dashboardItem(number, title, "table",
        gridRect(0, y, 3, 2), gridRect(0, y, 3, 2), gridRect(0, y, 2, 2))
    const first = make(88, "Bulk source", 0)
    const second = make(89, "Bulk observer", 2)
    const { fixture } = editableDashboardFixture([first, second])
    let rows = ["Bulk alpha", "Bulk beta"].map((title, index) => ({ id: id(401 + index), title, type: "note", tags: [] }))
    const writes = []
    let reads = 0
    fixture.libraryResponse = send => {
        reads++
        return send({ items: rows, has_more: false })
    }
    fixture.bulkResponse = (send, route, input) => {
        writes.push({ route, input })
        if (route === "/bulk/tags/add") rows.forEach(row => { row.tags = input.tags })
        if (route === "/bulk/tags/remove") rows.forEach(row => { row.tags = [] })
        if (route === "/bulk/delete" && input.items.length === 2) {
            const [completed] = input.items
            rows = rows.filter(row => row.id !== completed.id)
            return send({ detail: { message: "Interrupted", completed_items: [completed], deleted: 1 } }, 503)
        }
        if (route === "/bulk/delete") rows = []
        send({ deleted: input.items.length, modified: input.items.length, matched: input.items.length })
    }
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const source = `[data-container-id="${first.id}"]`
        const observer = `[data-container-id="${second.id}"]`
        const action = async name => {
            await ui.click("Bulk actions", source + " button")
            await ui.click(name, '[role="menuitem"]')
        }
        await command("Page.navigate", { url: libraryUrl })
        await ui.text("Bulk alpha")
        await evaluate(() => document.querySelector('a[href="/"]').click())
        await ui.click("Select all loaded items", source + " [role=checkbox]")
        await waitFor(() => evaluate(source => document.querySelector(source + " footer")?.textContent.includes("2 selected"),
            source), "both rows selected")
        await action("Set tags")
        await ui.input("Search tags", "Late tag")
        await ui.click("Late tag", '[role=dialog] [role=option]')
        const initial = reads
        await ui.click("Apply tags", ui.dialog + " button")
        await waitFor(() => reads >= initial + 2, "both active tables refetched")
        await waitFor(() => evaluate(observer =>
            document.querySelector(observer + " [data-table-rows]")?.textContent.includes("Late tag"), observer), "other table tag updated")
        await action("Unlink tags")
        await ui.click("Unlink tags", ui.dialog + " button")
        await waitFor(() => evaluate(observer =>
            !document.querySelector(observer + " [data-table-rows]").textContent.includes("Late tag"), observer), "other table tag removed")
        await action("Remove manual links")
        await ui.click("Remove manual links", ui.dialog + " button")
        await action("Delete")
        await ui.click("Delete", ui.dialog + " button")
        await ui.text("1 of 2 targets completed")
        await ui.click("Delete", ui.dialog + " button")
        await waitFor(() => rows.length === 0, "remaining delete completed")
        await evaluate(() => document.querySelector('a[href="/library"]').click())
        await ui.text("Your Library is empty.")
        assert.deepEqual(writes.map(write => write.route),
            ["/bulk/tags/add", "/bulk/tags/remove", "/bulk/links/remove", "/bulk/delete", "/bulk/delete"])
        assert.deepEqual(writes.at(-1).input.items, [{ id: id(402), type: "note" }])
    })
})

test("Dashboard single shortcut hover stays separate from its gear in Chrome", {
    skip: !executable, timeout: 75_000,
}, async () => {
    const compact = dashboardItem(166, "Light shortcut", "single", gridRect(0, 0), gridRect(0, 0), gridRect(0, 0))
    const expanded = dashboardItem(167, "Dark shortcut", "single",
        gridRect(2, 0, 3), gridRect(2, 0, 2), gridRect(0, 1, 2))
    const neutral = dashboardItem(168, "Untagged shortcut", "single",
        gridRect(6, 0, 3), gridRect(0, 1, 2), gridRect(0, 2, 2))
    const entries = [
        { tile: compact, title: "Light note", tags: [id(1), id(2)], background: "rgb(251, 246, 237)", color: "rgb(0, 0, 0)" },
        { tile: expanded, title: "A long title ".repeat(18).trim(), tags: [id(2)], background: "rgb(20, 20, 20)", color: "rgb(255, 255, 255)" },
        { tile: neutral, title: "Untagged note", tags: [] },
    ]
    const notes = new Map(entries.map(({ tile, title, tags }, index) => {
        tile.item_id = id(670 + index)
        return ["/notes/" + tile.item_id, { id: tile.item_id, type: "note", title, tags, created_at: stamp, updated_at: stamp,
            description: "Long description ".repeat(20).trim(), content: title + " body" }]
    }))
    const { fixture } = editableDashboardFixture(entries.map(({ tile }) => tile))
    fixture.tags[0].color = "#fbf6ed"
    fixture.tags[1].color = "#141414"
    fixture.shortcutResponse = (send, route) => {
        if (!notes.has(route)) return false
        send(notes.get(route))
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const tile = item => '[data-container-id="' + item.id + '"]'
        const itemButton = item => tile(item) + " [data-single-open]"
        const gear = item => tile(item) + " [data-single-actions] button"
        const trash = item => tile(item) + ' [data-single-actions] button[aria-label^="Remove "]'
        const pointAt = selector => waitFor(() => evaluate(selector => {
            const button = document.querySelector(selector)
            if (!button) return false
            button.scrollIntoView({ block: "nearest", inline: "nearest" })
            const bounds = button.getBoundingClientRect()
            const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
            return button.contains(document.elementFromPoint(point.x, point.y)) && point
        }, selector), "reachable control " + selector)
        const hover = async selector =>
            command("Input.dispatchMouseEvent", { type: "mouseMoved", ...await pointAt(selector) })
        const appearance = item => evaluate((selector, buttonSelector) => {
            const base = getComputedStyle(document.querySelector(selector + " article"))
            const button = getComputedStyle(document.querySelector(buttonSelector))
            return { base: base.backgroundColor, fill: button.backgroundColor, color: button.color,
                edge: button.boxShadow, decoration: button.textDecorationLine }
        }, tile(item), itemButton(item))
        const settled = () => waitFor(() => evaluate(() => document.querySelectorAll("[data-single-open]").length === 3),
            "three loaded shortcuts")

        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await settled()
        for (const { tile, background } of entries.filter(entry => entry.background)) {
            await waitFor(async () => (await appearance(tile)).base === background, tile.title + " first tag color")
        }
        for (const theme of ["Light", "Dark"]) {
            await ui.click("Toggle theme", "header button")
            await ui.click(theme, '[role="menuitem"]')
            await waitFor(() => evaluate(theme => document.documentElement.classList.contains("dark") === (theme === "Dark"), theme),
                theme + " theme")
            for (const { tile, background, color } of entries) {
                await hover(gear(tile))
                const resting = await waitFor(async () => {
                    const style = await appearance(tile)
                    return style.edge === "none" && style.fill === "rgba(0, 0, 0, 0)" && style
                }, tile.title + " resting surface")
                if (background) assert.equal(resting.base, background)
                await hover(itemButton(tile))
                const hovered = await waitFor(async () => {
                    const style = await appearance(tile)
                    return style.edge !== "none" && style.fill !== resting.fill && style
                }, tile.title + " button hover")
                assert.equal(hovered.decoration, "none")
                assert.equal(hovered.base, resting.base)
                if (color) assert.equal(hovered.color, color)
                assert.equal(await evaluate(selector => document.querySelector(selector).classList.contains("border-border"), gear(tile)), true)
            }
            await ui.click("Edit dashboard")
            for (const item of [compact, expanded]) {
                const selector = trash(item)
                await waitFor(() => buttonSurfacesAreOpaque(evaluate, selector), "opaque Single trash button in " + theme)
                const restingFill = await evaluate(selector => getComputedStyle(document.querySelector(selector)).backgroundColor, selector)
                await hover(selector)
                await waitFor(() => evaluate((selector, restingFill) => {
                    const button = document.querySelector(selector)
                    return button.matches(":hover") && getComputedStyle(button).backgroundColor !== restingFill
                }, selector, restingFill), "Single trash button hover in " + theme)
                assert.ok(await buttonSurfacesAreOpaque(evaluate, selector))
            }
            await ui.click("Cancel", ".dashboard-dock button")
        }
        // Move directly from the item surface to the gear to catch shared hover selectors.
        await hover(gear(neutral))
        await waitFor(async () => (await appearance(neutral)).edge === "none", "gear leaves the item surface at rest")
        const gearPoint = await pointAt(gear(neutral))
        await command("Input.dispatchMouseEvent", { type: "mousePressed", ...gearPoint, button: "left", clickCount: 1 })
        await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...gearPoint, button: "left", clickCount: 1 })
        await ui.text("Container settings")
        await ui.click("Cancel", ui.dialog + " button")

        const singleAddCount = () => evaluate(() => document.querySelectorAll('[data-single-view] button[aria-label^="Add "]').length)
        assert.equal(await singleAddCount(), 0)
        await ui.click("Edit dashboard")
        await waitFor(() => evaluate(() => !!document.querySelector("[data-dashboard-grid][data-editing]")), "editing mode")
        assert.equal(await singleAddCount(), 0)
        await ui.click("Cancel", "[data-dashboard-scroll] button")

        for (const [width, breakpoint] of [[1250, "desktop"], [760, "tablet"], [320, "mobile"]]) {
            await ui.viewport(width)
            await ui.breakpoint(breakpoint)
            await settled()
            await waitFor(() => evaluate((compact, expanded) => {
                const first = document.querySelector(compact + ' [data-single-view="compact"]')
                const second = document.querySelector(expanded + ' [data-single-view="expanded"]')
                const button = second?.querySelector("[data-single-open]")
                const summary = button && document.getElementById(button.getAttribute("aria-describedby"))
                if (!first || !button || !summary) return false
                const title = button.querySelector("[title]")
                const frame = second.getBoundingClientRect()
                const gearBounds = second.querySelector("[data-single-actions] button").getBoundingClientRect()
                return first.querySelector('[data-single-open] [aria-hidden="true"]')?.textContent === "L" &&
                    !!first.querySelector("[data-single-open] svg") && title.scrollWidth > title.clientWidth &&
                    summary.scrollWidth > summary.clientWidth && getComputedStyle(summary).textOverflow === "ellipsis" &&
                    button.getAttribute("aria-label") === "Open note " + title.title &&
                    gearBounds.left >= frame.left && gearBounds.right <= frame.right &&
                    summary.getBoundingClientRect().bottom <= frame.bottom
            }, tile(compact), tile(expanded)), "compact and expanded content fits at " + breakpoint)
        }

        await waitFor(() => evaluate(selector => {
            const button = document.querySelector(selector)
            button?.focus()
            return document.activeElement === button
        }, gear(compact)), "focus the compact gear")
        await ui.key("Tab", 9)
        await waitFor(() => evaluate(selector => {
            const button = document.querySelector(selector)
            return document.activeElement === button && button.matches(":focus-visible") &&
                getComputedStyle(button).outlineStyle !== "none"
        }, itemButton(compact)), "keyboard focus moves visibly to the item")
        const enter = { code: "Enter", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
        await command("Input.dispatchKeyEvent", { ...enter, type: "keyDown", text: "\r" })
        await command("Input.dispatchKeyEvent", { ...enter, type: "keyUp" })
        await ui.text("Light note body")
        await ui.click("Close", ui.dialog + " button")
        await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
        const touch = await pointAt(itemButton(neutral))
        await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch] })
        await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        await ui.text("Untagged note body")
    })
})

test("Dashboard single shortcuts adapt to tile dimensions and load only their needed data in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const make = (number, title, type, desktop, tablet, mobile) => ({
        ...dashboardItem(number, title, "single", desktop, tablet, mobile, type), item_id: id(number + 500),
    })
    const note = make(151, "Pinned note", "note", gridRect(0, 0), gridRect(0, 0), gridRect(0, 0))
    const file = make(152, "Pinned file", "file", gridRect(1, 0, 1, 2), gridRect(1, 0, 1, 2), gridRect(1, 0, 1, 2))
    const form = make(153, "Pinned form", "form", gridRect(2, 0, 3), gridRect(2, 0, 2), gridRect(0, 2, 2))
    const event = make(154, "Pinned event", "event", gridRect(5, 0, 3, 2), gridRect(2, 2, 2, 2), gridRect(0, 3, 2, 2))
    const { fixture, snapshot } = editableDashboardFixture([note, file, form, event])
    fixture.tags[0].color = "#fbf6ed"
    fixture.tags[1].color = "#141414"
    const itemData = (tile, title, tags = [], extra = {}) => ({
        id: tile.item_id, title, tags, created_at: stamp, updated_at: stamp, ...extra,
    })
    const noteData = itemData(note, "Économics study notes", [id(1), id(2)], { content: "Private note body" })
    const fileData = itemData(file, "Syllabus", [id(2)], { mime_type: "application/pdf", size: 2 * 1024 * 1024, filename: "syllabus.pdf" })
    const questions = [{ id: 1, title: "Check understanding", input_type: "true_false",
        options: [{ id: 1, answer: "True", description: null }, { id: 2, answer: "False", description: null }] }]
    const formData = itemData(form, "Practice quiz", [], { description: null, time_to_finish: null, questions, questions_version: 1 })
    const eventData = itemData(event, "Study group", [], {
        start_time: "2030-07-14T23:30:00Z", timezone: "Asia/Tokyo", description: null,
        repetition: null, duration_minutes: null, reminders: [], exceptions: [],
    })
    const summary = { id: id(770), form_id: form.item_id, score: 89.25, earned_points: null,
        max_points: null, finish_time: null, created_at: stamp }
    const completed = { ...summary, id: id(771), score: 0 }
    const summaryQueries = []
    let firstNote, laterOccurrence, startTime, futureReads = 0, fileHidden = false, didReset = false, didComplete = false
    fixture.shortcutResponse = (send, route, url, method) => {
        if (route === "/notes/" + note.item_id) {
            if (!firstNote) firstNote = () => send({ detail: "Try again" }, 503)
            else send(noteData)
        } else if (route === "/files/" + file.item_id) {
            if (fileHidden) send({ detail: "File not found" }, 404)
            else send(fileData)
        } else if (route === "/files/" + file.item_id + "/preview") {
            send(null, 206, { "Content-Type": "application/pdf" })
        } else if (route === "/forms/") {
            assert.deepEqual([...url.searchParams], [["ids", form.item_id], ["limit", "1"]])
            send([{ id: formData.id, title: formData.title, tags: [] }])
        } else if (route === "/forms/" + form.item_id) {
            send(formData)
        } else if (route === "/forms/" + form.item_id + "/attempts" && method === "POST") {
            send({ attempt_id: completed.id, form_id: form.item_id, title: formData.title, description: null,
                questions_version: 1, started_at: new Date().toISOString(), deadline: null,
                expires_at: new Date(Date.now() + 60_000).toISOString(), questions }, 201)
        } else if (route === `/forms/${form.item_id}/attempts/${completed.id}/submit` && method === "POST") {
            didComplete = true
            send(completed, 201)
        } else if (route === "/forms/" + form.item_id + "/responses") {
            if (method === "DELETE") {
                assert.equal(url.searchParams.get("expected_results_revision"), "0")
                didReset = true
                send(null, 204)
            } else {
                summaryQueries.push(Object.fromEntries(url.searchParams))
                send({ items: didComplete ? [completed] : didReset ? [] : [summary], has_more: false,
                    next_cursor: null, results_revision: Number(didReset) + Number(didComplete) })
            }
        } else if (route === "/events/" + event.item_id) {
            send(eventData)
        } else if (route === "/events/" + event.item_id + "/next-occurrence") {
            if (++futureReads === 1) {
                startTime = new Date(Date.now() + 5000).toISOString()
                send({ event_id: event.item_id, start_time: startTime, timezone: eventData.timezone })
            } else if (!laterOccurrence) {
                laterOccurrence = () => send(null)
            } else send(null)
        } else return false
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const tile = item => `[data-container-id="${item.id}"]`
        const inTile = (item, value) => waitFor(() => evaluate((selector, value) =>
            document.querySelector(selector)?.textContent.includes(value), tile(item), value), value)
        const presentation = (item, mode) => waitFor(() => evaluate((selector, mode) =>
            !!document.querySelector(selector + ' [data-single-view="' + mode + '"]'), tile(item), mode), mode + " " + item.title)
        const colors = item => evaluate(selector => {
            const style = getComputedStyle(document.querySelector(selector + " article"))
            return [style.backgroundColor, style.color]
        }, tile(item))
        await ui.viewport(1250)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await waitFor(() => firstNote, "note detail requested")
        await waitFor(() => evaluate(selector => !!document.querySelector(selector + ' [aria-label="Loading note"]'), tile(note)),
            "note loading and settings")
        firstNote()
        await inTile(note, "Could not load item")
        await ui.click("Retry", tile(note) + " button")
        await inTile(note, "É")
        await inTile(file, "S")
        await inTile(form, "Latest result 89.25%")
        await waitFor(() => evaluate((selector, start) => {
            const time = document.querySelector(selector + " time")
            return time?.dateTime === start && time.textContent === new Intl.DateTimeFormat("en-US", {
                timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short", hourCycle: "h23",
            }).format(new Date(start))
        }, tile(event), startTime), "next start formatted in the event timezone")
        assert.ok(summaryQueries.every(query => query.limit === "1" && !query.cursor))
        assert.equal(fixture.requests.some(request => request.route.endsWith("/preview") ||
            request.route === "/forms/" + form.item_id), false)
        for (const [item, mode] of [[note, "compact"], [file, "compact"], [form, "expanded"], [event, "expanded"]]) {
            await presentation(item, mode)
            assert.ok(await evaluate(selector => !!document.querySelector(selector + ' [aria-label^="Settings for"]'),
                tile(item)))
        }
        await waitFor(async () => (await colors(note))[0] === "rgb(251, 246, 237)", "first tag in stored order")
        assert.deepEqual(await colors(note), ["rgb(251, 246, 237)", "rgb(0, 0, 0)"])
        await waitFor(async () => (await colors(file))[0] === "rgb(20, 20, 20)", "dark first tag")
        assert.deepEqual(await colors(file), ["rgb(20, 20, 20)", "rgb(255, 255, 255)"])

        await waitFor(() => laterOccurrence, "fresh occurrence requested when the old start passes")
        await inTile(event, "Checking next occurrence")
        assert.equal(await evaluate(selector => !!document.querySelector(selector + " time"), tile(event)), false)
        laterOccurrence()
        await inTile(event, "No upcoming occurrence")

        await ui.viewport(825)
        await ui.breakpoint("tablet")
        await presentation(form, "expanded")
        await ui.viewport(390)
        await ui.breakpoint("mobile")
        await presentation(file, "compact")
        await ui.viewport(575)
        await ui.breakpoint("mobile")
        await presentation(file, "expanded")
        await inTile(file, "PDF · 2.0 MiB")
        assert.equal(await evaluate(selector => document.querySelector(selector).textContent.includes("Private note body"),
            tile(note)), false)
        await ui.viewport(390)
        await presentation(file, "compact")
        const dark = await colors(form)
        await ui.click("Toggle theme", "header button")
        await ui.click("Light", '[role="menuitem"]')
        await waitFor(async () => (await colors(form))[0] !== dark[0], "untagged card uses light theme")
        assert.equal((await colors(note))[0], "rgb(251, 246, 237)")

        await waitFor(() => evaluate(selector => {
            const button = document.querySelector(selector + ' [aria-label^="Open note"]')
            button?.focus()
            return !!button && document.activeElement === button
        }, tile(note)), "keyboard focus on the shortcut")
        const key = { code: "Enter", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
        await command("Input.dispatchKeyEvent", { ...key, type: "keyDown", text: "\r" })
        await command("Input.dispatchKeyEvent", { ...key, type: "keyUp" })
        await openedInView(evaluate, ui.dialog, noteData.title)
        await ui.text("Private note body")
        await ui.click("Close", ui.dialog + " button")
        await ui.click("Open file Syllabus", tile(file) + " button")
        await openedInView(evaluate, ui.dialog, fileData.title)
        await waitFor(() => fixture.requests.some(request => request.route.endsWith("/preview")), "binary preview after open")
        await ui.click("Close", ui.dialog + " button")
        await ui.click("Open quiz Practice quiz", tile(form) + " button")
        await openedInView(evaluate, ui.dialog, formData.title)
        await waitFor(() => fixture.requests.some(request => request.route === "/forms/" + form.item_id), "questions after open")
        await ui.click("", ui.dialog + " " + itemViewSwitch)
        await ui.click("Reset results", ui.dialog + " button")
        await ui.click("Reset results", resultResetButtons)
        await ui.text("Results reset.")
        await ui.click("Close", ui.dialog + " button")
        await inTile(form, "Not taken yet")
        await ui.click("Open quiz Practice quiz", tile(form) + " button")
        await openedInView(evaluate, ui.dialog, formData.title)
        await ui.click("Take quiz", ui.dialog + " button")
        await ui.click("Begin quiz", "main button")
        await ui.text("Check understanding")
        await ui.click("Submit", "main button")
        await ui.click("Submit quiz", ui.dialog + " button")
        await ui.text("Quiz complete")
        await ui.click("Back", "a")
        await inTile(form, "Latest result 0%")
        await ui.click("Open event Study group", tile(event) + " button")
        await openedInView(evaluate, ui.dialog, eventData.title)
        await ui.click("Close", ui.dialog + " button")

        // A later lookup may hide a file before the backend clears the stored reference.
        fileHidden = true
        await evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })))
        await inTile(file, "Item unavailable")
        assert.equal(snapshot.items[1].item_id, file.item_id)
        await waitFor(() => fixture.requests.filter(request => request.route === "/containers/").length > 1,
            "missing file rechecks the saved shortcut")
    })
})

test("Dashboard single picker searches, pages, replaces and clears items in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 75_000,
}, async () => {
    const tile = dashboardItem(155, "Focus shortcut", "single",
        gridRect(0, 0, 3), gridRect(0, 0, 2), gridRect(0, 0, 2))
    const { fixture, snapshot, writes } = editableDashboardFixture([tile])
    const old = { id: id(655), type: "note", title: "Original item", tags: [], content: "Original content" }
    const replacement = { id: id(656), type: "note", title: "Replacement item", tags: [],
        content: "Replacement note body", description: "**Existing note description**" }
    let releaseOriginal, deleted = false, failSearch = true
    const pickerReads = []
    fixture.libraryResponse = (send, url) => {
        const q = (url.searchParams.get("q") ?? "").toLowerCase()
        const ids = url.searchParams.getAll("ids")
        pickerReads.push({ collections: url.searchParams.getAll("collections"), q, ids })
        if (q === "temporarily unavailable" && failSearch) return send({ detail: "Library search failed." }, 503)
        if (q === "page example" && !url.searchParams.has("cursor")) {
            return send({ items: [], has_more: true, next_cursor: "second-page" })
        }
        const items = q === "page example" ? [replacement, { ...old, type: "event" }]
            : (deleted ? [old] : [old, replacement]).filter(item => item.title.toLowerCase().includes(q) &&
                (!ids.length || ids.includes(item.id)))
        return send({ items, has_more: false, next_cursor: null })
    }
    fixture.shortcutResponse = (send, route, _url, method) => {
        if (route === "/notes/" + old.id) releaseOriginal = () => send(old)
        else if (route === "/notes/" + replacement.id) {
            if (method === "DELETE") {
                deleted = true
                snapshot.items[0].item_id = null
                send({ deleted: 1 })
            } else if (deleted) send({ detail: "Missing note" }, 404)
            else send(replacement)
        } else return false
        return true
    }
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const selector = `[data-container-id="${tile.id}"]`
        const buttons = ui.dialog + " button"
        const settings = () => ui.click("Settings for Focus shortcut")
        const pick = async item => {
            await ui.input("Search items", item.title)
            await ui.click(item.title, ui.dialog + " [role=option]")
        }
        const selected = title => waitFor(() => evaluate(title =>
            [...document.querySelectorAll('[role=dialog] [data-slot="badge"][data-variant="outline"]')]
                .some(badge => badge.title === title), title), title + " selected badge")
        await ui.viewport(1280)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.click("Select an item for Focus shortcut", selector + " button")
        await ui.input("Search items", "Original")
        await waitFor(() => evaluate(() => !!document.querySelector('[role=dialog] [role=option][aria-label="Original item"]')),
            "keyboard option")
        await evaluate(() => document.querySelector('[role=dialog] input[aria-label="Search items"]').focus())
        await ui.key("ArrowDown", 40)
        await ui.key("Enter", 13)
        await selected(old.title)
        assert.equal(writes.length, 0)
        await ui.click("Save", buttons)
        await waitFor(() => releaseOriginal, "selected note requested")
        await ui.viewport(320, 480)
        await settings()
        await selected(old.title)
        await pick(replacement)
        await selected(replacement.title)
        await ui.click("Cancel", buttons)
        assert.equal(snapshot.items[0].item_id, old.id)

        await settings()
        await ui.input("Search items", "temporarily unavailable")
        await ui.text("Could not load items.")
        failSearch = false
        await ui.click("Retry item search", buttons)
        await ui.text("No matching items.")
        await selected(old.title)
        await ui.input("Search items", "page example")
        await ui.click("Load more items", buttons)
        const point = await waitFor(() => evaluate(() => {
            const option = document.querySelector('[role=dialog] [role=option][aria-label="Replacement item"]')
            if (!option) return false
            const rect = option.getBoundingClientRect()
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        }), "touch item on the next page")
        assert.equal(await evaluate(() => document.querySelectorAll('[role=dialog] [role=option]').length), 1)
        await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
        await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] })
        await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        await selected(replacement.title)
        await command("Emulation.setTouchEmulationEnabled", { enabled: false })
        assert.ok(pickerReads.every(read => read.collections.length === 1 && read.collections[0] === "notes"))
        fixture.settingsWrite = (_res, send) => send({ detail: "Item not found." }, 404)
        await ui.click("Save", buttons)
        await ui.text("The selected item is unavailable.")
        assert.equal(snapshot.items[0].item_id, old.id)
        await selected(replacement.title)
        fixture.settingsWrite = null
        await ui.click("Save", buttons)
        await waitFor(() => snapshot.items[0].item_id === replacement.id, "replacement saved")

        await settings()
        await selected(replacement.title)
        await ui.click("Clear item", buttons)
        await ui.click("Save", buttons)
        await waitFor(() => snapshot.items[0].item_id === null, "selection cleared")
        await ui.viewport(1280)
        await settings()
        await pick(replacement)
        await ui.click("Save", buttons)
        await ui.text("Existing note description")
        assert.equal(await evaluate(selector => document.querySelector(selector + " strong")?.textContent,
            selector), "Existing note description")
        releaseOriginal()
        // Change the server data while the shortcut still has an older cached detail.
        replacement.content = "Fresh replacement body"
        await ui.click("Edit dashboard")
        await evaluate(selector => document.querySelector(selector + " [data-dashboard-grip]").focus(), selector)
        await command("Input.dispatchKeyEvent", { type: "keyDown", code: "ArrowRight", key: "ArrowRight" })
        const moved = await ui.xAt(1, 12)
        await ui.coordinate(tile.id, moved, 0)
        await ui.click("Open note Replacement item", selector + " button")
        await ui.text("Fresh replacement body")
        await waitFor(() => evaluate(() => {
            const toggle = document.querySelector('[role=dialog] [role=switch]')
            if (!toggle) return false
            toggle.click()
            return true
        }), "switch to note editing")
        await waitFor(() => evaluate(() => document.querySelector(
            '#edit-note-content .mdxeditor-rich-text-editor [contenteditable="true"]')?.textContent === "Fresh replacement body"), "fresh editor draft")
        await ui.click("Delete", ui.dialog + " button")
        await waitFor(() => deleted, "existing note deletion endpoint")
        await waitFor(() => evaluate(selector => !!document.querySelector(selector + ' [data-single-state="empty"]'),
            selector), "shortcut remains and prompts for selection")
        await ui.coordinate(tile.id, moved, 0)
        await ui.click("Save")
        await ui.coordinate(tile.id, moved, 0)
        assert.deepEqual(writes.map(write => [write.method, write.input.item_id]), [
            ["PATCH", old.id], ["PATCH", replacement.id], ["PATCH", replacement.id], ["PATCH", null],
            ["PATCH", replacement.id], ["PATCH", undefined],
        ])
        assert.equal(snapshot.items[0].item_id, null)
    })
})

function calendarControls({ command, evaluate }) {
    async function click(selector, label) {
        const point = await waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(node =>
                node.getBoundingClientRect().width > 0 &&
                (!label || node.textContent.trim() === label || node.getAttribute("aria-label") === label))
            if (!element) return false
            element.scrollIntoView({ block: "nearest", inline: "nearest" })
            const { x, y, width, height } = element.getBoundingClientRect()
            const point = { x: x + width / 2, y: y + height / 2 }
            return element.contains(document.elementFromPoint(point.x, point.y)) && point
        }, selector, label), label ?? selector)
        await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 })
        await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 })
    }

    async function key(key) {
        const codes = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowDown: 40 }
        const event = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] }
        await command("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(key === "Enter" ? { text: "\r" } : {}) })
        await command("Input.dispatchKeyEvent", { type: "keyUp", ...event })
    }

    const openMonth = tile => click(tile + ' button[aria-label="Month"]')
    const openYear = tile => click(tile + ' button[aria-label="Year"]')
    const monthName = (month, format) => evaluate((month, format) =>
        new Intl.DateTimeFormat("en-US", { month: format, timeZone: "UTC" })
            .format(new Date(Date.UTC(2000, month - 1, 1))), month, format)
    const searchYear = year => waitFor(() => evaluate(year => {
        const input = document.querySelector('input[aria-label="Search year"]')
        if (!input || input !== document.activeElement) return false
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(year))
        input.dispatchEvent(new Event("input", { bubbles: true }))
        return true
    }, year), "search year")

    return {
        click, key, openMonth, openYear, searchYear, monthName,
        async selectMonth(tile, month, format = "long") {
            const trigger = tile + ' button[aria-label="Month"]'
            const label = await monthName(month, format)
            await openMonth(tile)
            await click('[role="listbox"] [role="option"]', label)
            await waitFor(() => evaluate((selector, label) => {
                const button = document.querySelector(selector)
                return button?.getAttribute("aria-description") === label && button.getAttribute("aria-expanded") !== "true"
            }, trigger, label), "selected month " + label)
        },
        async selectYear(tile, year) {
            await openYear(tile)
            await searchYear(year)
            // The input stays focused while the positioned popup updates the result.
            await waitFor(() => evaluate(label => [...document.querySelectorAll('[data-slot="command-item"]')]
                .some(option => option.textContent.trim() === label), String(year)), "year option")
            await key("Enter")
            await waitFor(() => evaluate((selector, label) =>
                document.querySelector(selector)?.getAttribute("aria-description") === label &&
                !document.querySelector('[data-open] input[aria-label="Search year"]'),
            tile + ' button[aria-label="Year"]', String(year)), "selected year " + year)
        },
    }
}

test("Dashboard calendars page month data, preview independent filters and open event modals in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 90_000,
}, async () => {
    const first = dashboardItem(157, "Course calendar", "calendar",
        gridRect(0, 0, 8, 7), gridRect(0, 0, 4, 4), gridRect(0, 0, 2, 4), "event")
    const second = { ...dashboardItem(158, "Other calendar", "calendar",
        gridRect(0, 7, 4, 4), gridRect(0, 4, 4, 4), gridRect(0, 4, 2, 4), "event"),
    filter_tags: [id(2)], filter_match: "any" }
    const pinned = { ...dashboardItem(159, "Pinned meeting", "single",
        gridRect(0, 11, 2), gridRect(0, 8, 2), gridRect(0, 8, 2), "event"), item_id: id(757) }
    const { fixture, snapshot, writes } = editableDashboardFixture([first, second, pinned])
    const tagLookups = []
    fixture.tagLookupResponse = (send, ids) => {
        tagLookups.push(ids)
        send(fixture.tags.filter(tag => ids.includes(tag.id)))
    }
    Object.assign(fixture.tags[0], { name: "Course", color: "#123456" })
    Object.assign(fixture.tags[1], { name: "Other", color: "#aa3333" })
    const row = (index, title, start_time, tags, end_time = null) => ({
        event_id: id(757 + index), title, start_time, end_time, tags, timezone: "Europe/Prague",
        occurrence_date: start_time.slice(0, 10), is_repeating: index === 3, reminders: [], description: null,
    })
    const rows = [
        row(0, "Cross-midnight meeting", "2026-03-28T22:00:00Z", [id(1)], "2026-03-29T22:00:00Z"),
        row(1, "Late point event", "2026-03-28T23:30:00Z", [id(2)]),
        row(2, "Unfiled review", "2026-03-29T05:30:00Z", []),
        row(3, "Recurring lab", "2026-03-29T11:00:00Z", [id(2), id(1)]),
        row(4, "Final page study group", "2026-03-29T15:00:00Z", [id(1)]),
    ]
    const calendarReads = []
    let creation
    const details = item => ({
        id: item.event_id, title: item.title, timezone: item.timezone, start_time: item.start_time,
        duration_minutes: item.end_time ? 1440 : null, description: null, repetition: null,
        tags: item.tags, reminders: [], exceptions: [], updated_at: stamp, created_at: stamp,
    })
    fixture.shortcutResponse = (send, route, url, method) => {
        if (route === "/events/occurrences") {
            const start = Date.parse(url.searchParams.get("range_start"))
            const end = Date.parse(url.searchParams.get("range_end"))
            const tags = url.searchParams.getAll("tags")
            const match = url.searchParams.get("match")
            const cursor = Number(url.searchParams.get("cursor") ?? 0)
            calendarReads.push({ start, end, tags, match, cursor })
            const visible = rows.filter(item => {
                if (Date.parse(item.start_time) >= end ||
                    (item.end_time ? Date.parse(item.end_time) <= start : Date.parse(item.start_time) < start)) return false
                if (match === "none") return !item.tags.length
                if (match === "exact") return tags.length === item.tags.length && tags.every(tag => item.tags.includes(tag))
                return !tags.length || tags.some(tag => item.tags.includes(tag))
            })
            const more = visible.length > cursor + 2
            send(visible.slice(cursor, cursor + 2), 200, { "X-Has-More": String(more), ...(more ? { "X-Next-Cursor": String(cursor + 2) } : {}) })
        } else if (method === "GET" && route === "/events/" + pinned.item_id) send(details(rows[0]))
        else if (method === "GET" && route === "/events/" + pinned.item_id + "/next-occurrence") send(null)
        else return false
        return true
    }
    function middleware(req, res, next) {
        const path = new URL(req.url, "http://fixture").pathname
        const creating = req.method === "POST" && path === "/fixture-api/events/"
        const updating = req.method === "PATCH" && path === "/fixture-api/events/" + pinned.item_id
        if (!creating && !updating) return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            const input = JSON.parse(body)
            if (creating) {
                creation = input
                rows.push(row(9, input.title, input.start_time, input.tags))
            } else Object.assign(rows[0], input)
            res.writeHead(creating ? 201 : 200, { "Content-Type": "application/json" })
            res.end(JSON.stringify(creating ? { inserted_id: id(766) } : details(rows[0])))
        })
    }

    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const controls = calendarControls(browser)
        const tile = item => `[data-container-id="${item.id}"]`
        const buttons = item => tile(item) + " button"
        const day = (item, date) => tile(item) + ` [data-calendar-day="${date}"]`
        const dayCount = (item, date, total) => waitFor(() => evaluate((selector, total) =>
            document.querySelector(selector)?.getAttribute("aria-label")?.endsWith("," + " " + total +
                (total === 1 ? " event" : " events")), day(item, date), total), `${total} occurrences on ${date}`)
        const checkPreviews = (item, date, visible, hidden) => waitFor(() => evaluate((selector, dayNumber, visible, hidden) => {
            const cell = document.querySelector(selector)
            const overflow = hidden ? "+" + hidden : ""
            return cell?.querySelectorAll("[data-event-dot]").length === visible &&
                (cell.querySelector("[data-calendar-overflow]")?.textContent ?? "") === overflow &&
                cell.textContent.trim() === dayNumber + overflow && !cell.querySelector("[title]")
        }, day(item, date), String(Number(date.slice(-2))), visible, hidden),
        `${visible} dots and ${hidden} hidden events on ${date}`)
        const showDay = (item, date) => waitFor(() => evaluate(selector => {
            const button = document.querySelector(selector)
            if (!button) return false
            button.click()
            return true
        }, day(item, date)), "open day " + date)
        const selectMonth = async (item, month) => {
            const selector = tile(item) + ' button[aria-label="Month"]'
            // Leave room for the portaled month options even when the tile starts below the dock.
            await evaluate(selector => { document.querySelector(selector).scrollIntoView({ block: "center" }) }, selector)
            await controls.selectMonth(tile(item), month)
            const label = await controls.monthName(month, "long")
            await waitFor(() => evaluate((selector, label) => document.querySelector(selector)?.getAttribute("aria-description") === label,
                selector, label), item.title + " month " + label)
        }
        const selectYear = async (item, year) => {
            await controls.selectYear(tile(item), year)
            await waitFor(() => evaluate(selector => !document.querySelector(selector),
                '[data-open] input[aria-label="Search year"]'), "year picker closed")
        }
        const field = (name, value) => waitFor(() => evaluate((name, value) => {
            const input = document.querySelector('[role=dialog] input[name="' + name + '"]')
            if (!input || input.disabled) return false
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value)
            input.dispatchEvent(new Event("input", { bubbles: true }))
            return true
        }, name, value), name)
        await command("Emulation.setTimezoneOverride", { timezoneId: "Europe/Prague" })
        await ui.viewport(1260)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await waitFor(() => evaluate(selector => !!document.querySelector(selector + ' [aria-current="date"]'), tile(first)),
            "today initially highlighted")
        await selectYear(first, 2026)
        await selectMonth(first, 3)
        await dayCount(first, "2026-03-29", 5)
        assert.ok(calendarReads.some(read => read.start === Date.parse("2026-02-28T23:00:00Z") &&
            read.end === Date.parse("2026-03-31T22:00:00Z") && read.cursor === 4))
        assert.equal(await evaluate(selector => document.querySelectorAll(selector + " tbody tr").length, tile(first)), 6)
        const { nodes } = await command("Accessibility.getFullAXTree")
        const headings = nodes.filter(node => node.role?.value === "columnheader").map(node => node.name?.value)
        assert.deepEqual(headings.slice(0, 7), ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"])
        await checkPreviews(first, "2026-03-29", 3, 2)
        await ui.viewport(1100)
        await checkPreviews(first, "2026-03-29", 2, 3)
        await ui.viewport(1260)
        await checkPreviews(first, "2026-03-29", 3, 2)
        await waitFor(() => evaluate(selector => {
            const dot = document.querySelector(selector + " [data-event-dot]")
            return dot && getComputedStyle(dot).backgroundColor === "rgb(18, 52, 86)"
        }, day(first, "2026-03-29")), "first tag color")

        await waitFor(() => evaluate(selector => {
            const overflow = document.querySelector(selector + " [data-calendar-overflow]")
            if (!overflow) return false
            overflow.click()
            return true
        }, day(first, "2026-03-29")), "open day by its overflow count")
        await ui.text("Final page study group")
        await ui.text("Continues until midnight")
        await ui.click("Close", ui.dialog + " button")
        await waitFor(() => evaluate(selector => document.activeElement?.matches(selector), day(first, "2026-03-29")),
            "restore focus to the date")
        assert.ok(await ui.headerAddAtRight(tile(first), "Add event to Course calendar"), "calendar header add is right-aligned")
        await ui.click("Add event to Course calendar", tile(first) + " header button")
        await waitFor(() => evaluate(() => document.querySelector('[role=dialog] input[name=date]')?.value === ""),
            "past date does not seed the create form")
        await ui.click("Cancel", ui.dialog + " button")

        await selectYear(second, 2026)
        await selectMonth(second, 3)
        await dayCount(second, "2026-03-29", 2)
        assert.equal(await evaluate(selector => !!document.querySelector(selector + ' [aria-label^="Settings for"]'), tile(first)), false)
        await ui.filterTags(tile(first))
        await ui.input("Search tags", "Course")
        await ui.click("Course", ui.dialog + " [role=option]")
        await ui.click("Close", ui.dialog + " button")
        await ui.filterOption(tile(first), "Filter mode", "Exactly selected tags")
        await dayCount(first, "2026-03-29", 2)
        await checkPreviews(first, "2026-03-29", 2, 0)
        assert.ok(calendarReads.some(read => read.match === "exact" && read.tags[0] === id(1)))
        await ui.click("Cancel", buttons(first))
        await dayCount(first, "2026-03-29", 5)
        await dayCount(second, "2026-03-29", 2)
        await ui.filterTags(tile(first))
        await ui.input("Search tags", "Course")
        await ui.click("Course", ui.dialog + " [role=option]")
        await ui.click("Close", ui.dialog + " button")
        await dayCount(first, "2026-03-29", 3)

        await ui.viewport(390)
        await ui.breakpoint("mobile")
        await dayCount(first, "2026-03-29", 3)
        await dayCount(second, "2026-03-29", 2)
        await checkPreviews(first, "2026-03-29", 1, 2)
        await ui.click("Save filters", buttons(first))
        await waitFor(() => snapshot.items[0].filter_tags[0] === id(1), "persisted calendar filters")
        assert.deepEqual(writes.at(-1).input, { filter_tags: [id(1)], filter_match: "any" })

        await showDay(first, "2026-03-29")
        await waitFor(() => evaluate(() => {
            const button = [...document.querySelectorAll('[role=dialog] li button')].find(el =>
                el.textContent.includes("Cross-midnight meeting"))
            if (!button) return false
            button.click()
            return true
        }), "open meeting from day dialog")
        await openedInView(evaluate, ui.dialog, "Cross-midnight meeting")
        await ui.click("", ui.dialog + " " + itemViewSwitch)
        await field("title", "Updated meeting")
        await ui.click("Save changes", ui.dialog + " button")
        await waitFor(() => evaluate(selector => !!document.querySelector(selector + ' [aria-label="Open event Updated meeting"]'),
            tile(pinned)), "refresh the single view after edit")
        await showDay(first, "2026-03-29")
        await ui.text("Updated meeting")
        await ui.click("Close", ui.dialog + " button")

        await ui.click("Today", buttons(first))
        await ui.click("Next month", buttons(first))
        const chosen = await waitFor(() => evaluate(selector => {
            const first = document.querySelector(selector + " [data-calendar-day]")
            if (first?.dataset.calendarDay.slice(-2) !== "01") return false
            first.click()
            return first.dataset.calendarDay
        }, tile(first)), "select a future day")
        await ui.text("No events on this day.")
        await ui.click("Close", ui.dialog + " button")
        await ui.click("Add event to Course calendar", tile(first) + " header button")
        const [chosenYear, chosenMonth, chosenDay] = chosen.split("-")
        await waitFor(() => evaluate(date =>
            document.querySelector('[role=dialog] input[name=date]')?.value === date &&
            !!document.querySelector('[role=dialog] [aria-label^="Remove Course"]'), `${chosenMonth}/${chosenDay}/${chosenYear}`),
        "editable date and tag defaults")
        await field("title", "Created in the calendar")
        await field("time", "12:30")
        await ui.click("Create", ui.dialog + " button")
        await waitFor(() => creation, "event created through modal")
        assert.deepEqual(creation.tags, [id(1)])
        await dayCount(first, chosen, 1)

        await ui.filterTags(tile(first))
        await ui.input("Search tags", "Late tag")
        await ui.click("Late tag", ui.dialog + " [role=option]")
        await ui.click("Close", ui.dialog + " button")
        const draftRange = await waitFor(() => calendarReads.find(read => read.tags.includes(id(33)) &&
            read.start <= Date.parse(creation.start_time) && read.end > Date.parse(creation.start_time)),
        "draft-only tag requested")
        await dayCount(first, chosen, 1)
        await waitFor(() => tagLookups.some(ids => ids.includes(id(1)) && ids.includes(id(33))), "draft tag lookup completed")
        const beforeDelete = calendarReads.length
        const beforeLookups = tagLookups.length
        fixture.tags = fixture.tags.filter(tag => ![id(1), id(33)].includes(tag.id))
        Object.assign(snapshot.items[0], { filter_tags: [], filter_match: null })
        await evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })))
        try {
            await waitFor(() => calendarReads.slice(beforeDelete).some(read => read.start === draftRange.start && read.end === draftRange.end &&
                read.match === null && !read.tags.length), "deleted tags reconcile the unsaved draft")
        } catch (error) {
            assert.fail(JSON.stringify({ reason: error.message, draftRange, reads: calendarReads.slice(beforeDelete),
                tagLookups: tagLookups.slice(beforeLookups) }))
        }
        const color = () => evaluate(selector => getComputedStyle(document.querySelector(selector + " article")).backgroundColor, tile(first))
        const dark = await color()
        await ui.click("Toggle theme", "header button")
        await ui.click("Light", '[role="menuitem"]')
        await waitFor(async () => await color() !== dark, "calendar light theme")
    })
})

test("Dashboard calendar selectors keep the month layout stable across four, five and six weeks in Chrome", {
    skip: !executable, timeout: 120_000,
}, async () => {
    const tile = dashboardItem(159, "Calendar layout", "calendar",
        gridRect(0, 0, 8, 7), gridRect(0, 0, 3, 4), gridRect(0, 0, 2, 4), "event")
    Object.assign(tile, { filter_tags: [id(1)], filter_match: "any" })
    const { fixture } = editableDashboardFixture([tile])
    let holdMonth = null
    let completeMonth
    fixture.shortcutResponse = (send, route, url) => {
        if (route !== "/events/occurrences" || !url.searchParams.has("tags")) return false
        if (holdMonth && url.searchParams.get("range_start")?.startsWith(holdMonth)) {
            holdMonth = null
            completeMonth = () => send([], 200, { "X-Has-More": "false" })
        } else send([], 200, { "X-Has-More": "false" })
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const controls = calendarControls(browser)
        const root = `[data-container-id="${tile.id}"]`
        const buttons = root + " button"
        const monthTrigger = buttons + '[aria-label="Month"]'
        const shown = date => waitFor(() => evaluate((root, date) =>
            document.querySelector(root + " [data-calendar-day]")?.dataset.calendarDay === date, root, date), date)
        const emptyMonthReady = async () => {
            await waitFor(() => evaluate(root =>
                !!document.querySelector(root + ' [data-calendar-day][aria-label$=", 0 events"]'), root), "loaded empty month")
            assert.equal(await evaluate(root => document.querySelector(root).textContent.includes("No events this month"), root), false)
        }
        const checkCompactNavigation = async () => {
            assert.ok(await evaluate(root => {
                const navigation = document.querySelector(root + " .dashboard-calendar-navigation")
                const bounds = navigation.getBoundingClientRect()
                const style = getComputedStyle(navigation)
                const [pickers, actions] = [...navigation.children].map(row =>
                    [...row.querySelectorAll("button")].map(button => button.getBoundingClientRect()))
                return pickers.length === 2 && actions.length === 4 && pickers[0].bottom < actions[0].top &&
                    [pickers, actions].every(row => {
                        const [first] = row
                        return Math.abs(first.left - bounds.left - parseFloat(style.paddingLeft)) <= 1 &&
                            Math.abs(bounds.right - row.at(-1).right - parseFloat(style.paddingRight)) <= 1 &&
                            row.every(button => Math.abs(button.width - first.width) <= 1 && button.top === first.top)
                    })
            }, root), "both compact navigation rows fill the tile width")
        }
        const geometry = () => evaluate(root => {
            const tile = document.querySelector(root)
            const body = tile.querySelector("[data-calendar-scroll]")
            const grid = body.querySelector('[role="grid"]')
            const day = grid.querySelector("[data-calendar-day]")
            const dimensions = element => {
                const { top, width, height } = element.getBoundingClientRect()
                return [top, width, height]
            }
            return {
                grid: dimensions(grid), cell: dimensions(day),
                rowHeights: [...grid.tBodies[0].rows].map(row => row.getBoundingClientRect().height),
                addButton: dimensions(tile.querySelector('header button[aria-label="Add event to Calendar layout"]')),
                navigation: dimensions(tile.querySelector('[aria-label="Navigate Calendar layout"]')),
                overflow: [body.scrollWidth - body.clientWidth, body.scrollHeight - body.clientHeight],
            }
        }, root)
        const checkColumns = async labels => {
            const layout = await evaluate(root => {
                const body = document.querySelector(root + " [data-calendar-scroll]")
                const grid = body.querySelector('[role="grid"]')
                const headingCells = [...grid.tHead.rows[0].cells]
                const bounds = node => {
                    const { left, width } = node.getBoundingClientRect()
                    return [left, width]
                }
                const rows = [...grid.tBodies[0].rows]
                const currentWeek = rows.find(row => row.hasAttribute("data-current-week"))
                return {
                    gridWidth: grid.getBoundingClientRect().width,
                    bodyWidth: body.clientWidth - parseFloat(getComputedStyle(body).paddingLeft) -
                        parseFloat(getComputedStyle(body).paddingRight),
                    headings: headingCells.map(bounds),
                    labels: headingCells.map(cell => cell.innerText.trim()),
                    rows: rows.map(row => [...row.cells].map(bounds)),
                    emptyWeeks: rows.filter(row => !row.querySelector("[data-calendar-day]")).length,
                    highlighted: currentWeek && [...currentWeek.cells].every(cell =>
                        getComputedStyle(cell).backgroundColor !== "rgba(0, 0, 0, 0)"),
                    buttonsAligned: rows.every(row => [...row.cells].every((cell, index) => {
                        const [headingStart, headingWidth] = bounds(headingCells[index].firstElementChild)
                        const button = cell.querySelector("[data-calendar-day]")
                        if (!button) return true
                        const [dayStart, dayWidth] = bounds(button)
                        return Math.abs(dayStart - headingStart) < 1 && Math.abs(dayWidth - headingWidth) < 1
                    })),
                }
            }, root)
            assert.ok(Math.abs(layout.gridWidth - layout.bodyWidth) < 1, JSON.stringify(layout))
            assert.deepEqual(layout.labels, labels)
            assert.equal(layout.headings.length, 7)
            assert.ok(layout.headings.every(([, width]) => Math.abs(width - layout.gridWidth / 7) < 1))
            assert.equal(layout.emptyWeeks, 0)
            assert.deepEqual(layout.rows, layout.rows.map(() => layout.headings))
            assert.ok(layout.highlighted, "the current week has a background across all seven cells")
            assert.ok(layout.buttonsAligned, "weekday headings and day buttons align")
            const { nodes } = await command("Accessibility.getFullAXTree")
            assert.deepEqual(nodes.filter(node => node.role?.value === "columnheader").map(node => node.name?.value),
                ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"])
        }

        await command("Emulation.setTimezoneOverride", { timezoneId: "UTC" })
        await ui.viewport(1260)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        const today = await waitFor(() => evaluate(root => {
            const tile = document.querySelector(root)
            const day = tile?.querySelector('[aria-current="date"]')
            if (!day) return false
            return { date: day.dataset.calendarDay,
                currentRows: tile.querySelectorAll("tr[data-current-week]").length,
                inCurrentRow: !!day.closest("tr[data-current-week]"),
                primary: getComputedStyle(day).backgroundColor !== getComputedStyle(
                    tile.querySelector('[data-calendar-day]:not([aria-current])')).backgroundColor }
        }, root), "current week and today", 60_000)
        assert.deepEqual([today.currentRows, today.inCurrentRow, today.primary], [1, true, true])
        await checkColumns(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"])
        await ui.viewport(1100)
        await ui.breakpoint("desktop")
        await waitFor(async () => (await geometry()).grid[1] < 720, "medium calendar width within desktop Dashboard")
        await checkColumns(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])
        await ui.viewport(320)
        await ui.breakpoint("mobile")
        await shown(today.date.slice(0, 7) + "-01")
        await waitFor(async () => (await geometry()).grid[1] < 440, "narrow calendar width")
        await checkColumns(["M", "T", "W", "T", "F", "S", "S"])
        await ui.viewport(1260)
        await ui.breakpoint("desktop")
        await waitFor(async () => (await geometry()).grid[1] >= 720, "wide calendar width restored")

        await controls.openYear(root)
        assert.equal(await waitFor(() => evaluate(() => document.querySelectorAll('[data-slot="command-item"]').length),
            "nearby years"), 21)
        await controls.searchYear(10000)
        await ui.text("Enter a year from 1 to 9999.")
        await controls.key("Escape")
        await waitFor(() => evaluate(root => document.activeElement?.matches(root + ' button[aria-label="Year"]'), root),
            "year trigger focus after Escape")
        assert.equal(await evaluate(root => document.querySelector(root + ' [aria-current="date"]')?.dataset.calendarDay, root),
            today.date)

        await controls.openYear(root)
        await controls.searchYear(2027)
        await waitFor(() => evaluate(() => document.querySelector('[data-slot="command-item"][data-selected="true"]')?.textContent === "2027"),
            "exact year keyboard selection")
        await controls.key("Enter")
        await controls.selectMonth(root, 2)
        await shown("2027-02-01")
        await emptyMonthReady()
        const desktop = await geometry()
        assert.equal(desktop.rowHeights.length, 4)
        assert.ok(desktop.rowHeights.every(height => height === desktop.rowHeights[0]))
        assert.deepEqual(desktop.overflow, [0, 0])

        for (const [month, occupiedWeeks] of [[4, 5], [5, 6]]) {
            holdMonth = `2027-0${month}`
            await controls.selectMonth(root, month)
            await shown(`2027-0${month}-01`)
            await waitFor(() => completeMonth && evaluate(root => !!document.querySelector(root + ' [aria-label="Loading occurrences"]'), root),
                "pending month with its calendar grid")
            const pending = await geometry()
            assert.equal(pending.rowHeights.length, occupiedWeeks)
            assert.ok(Math.abs(pending.grid[2] - desktop.grid[2]) <= 1, "the populated weeks fill the desktop calendar")
            assert.deepEqual(pending.overflow, [0, 0])
            completeMonth()
            completeMonth = null
            await emptyMonthReady()
            assert.deepEqual(await geometry(), pending)
        }

        // The themed month selector supports keyboard movement and selection.
        await evaluate(selector => document.querySelector(selector).focus(), monthTrigger)
        await controls.key("ArrowDown")
        await waitFor(() => evaluate(() => document.activeElement?.matches('[role="option"][data-selected]')),
            "focus on the selected month")
        await controls.key("ArrowDown")
        const june = await controls.monthName(6, "long")
        await waitFor(() => evaluate(label => document.activeElement?.matches('[role="option"][data-highlighted]') &&
            document.activeElement.textContent === label, june), "keyboard focus moves to June")
        await controls.key("Enter")
        await shown("2027-06-01")
        await controls.selectMonth(root, 12)
        await ui.click("Next month", buttons)
        await shown("2028-01-01")
        await ui.click("Previous month", buttons)
        await shown("2027-12-01")
        await controls.selectYear(root, 9999)
        await shown("9999-12-01")
        assert.ok(await evaluate(selector => document.querySelector(selector)?.disabled, buttons + '[aria-label="Next month"]'))
        await controls.selectMonth(root, 1)
        await shown("9999-01-01")
        await controls.selectYear(root, 1)
        await shown("0001-01-01")
        assert.ok(await evaluate(selector => document.querySelector(selector)?.disabled, buttons + '[aria-label="Previous month"]'))
        await ui.click("Today", buttons)
        await shown(today.date.slice(0, 7) + "-01")

        await controls.selectYear(root, 2027)
        await controls.selectMonth(root, 2)
        await ui.viewport(760)
        await ui.breakpoint("tablet")
        assert.equal(await evaluate(selector => document.querySelector(selector).textContent, monthTrigger),
            await controls.monthName(2, "long"))
        await checkCompactNavigation()
        await ui.viewport(320)
        await ui.breakpoint("mobile")
        assert.equal(await evaluate(selector => document.querySelector(selector).textContent, monthTrigger),
            await controls.monthName(2, "short"))
        await checkCompactNavigation()
        const mobile = await geometry()
        assert.deepEqual(mobile.overflow, [0, 0], "the four-week month fits without scrolling")
        assert.ok(await evaluate(root => {
            const body = document.querySelector(root + " [data-calendar-scroll]")
            const bounds = body.getBoundingClientRect()
            const grid = body.querySelector('[role="grid"]').getBoundingClientRect()
            return Math.abs(grid.left - bounds.left - (bounds.right - grid.right)) <= 1 &&
                bounds.bottom - grid.bottom >= 7 && bounds.bottom - grid.bottom <= 9
        }, root), "a fitting calendar has even side spacing and bottom padding")
        await controls.selectMonth(root, 5, "short")
        await shown("2027-05-01")
        const mobileMay = await geometry()
        assert.equal(mobileMay.overflow[0], 0)
        assert.ok(mobileMay.overflow[1] > 0, "the remaining dates in a six-week month are reachable by scrolling")
        assert.deepEqual(mobileMay.addButton, mobile.addButton)
        assert.ok(await evaluate(root => {
            const tile = document.querySelector(root)
            const body = tile.querySelector("[data-calendar-scroll]")
            body.scrollTop = body.scrollHeight
            const last = tile.querySelector('[data-calendar-day="2027-05-31"]').getBoundingClientRect()
            const bounds = body.getBoundingClientRect()
            const bottomGap = bounds.bottom - last.bottom
            return body.scrollTop > 0 && last.top >= bounds.top && bottomGap >= 8 && bottomGap <= 11
        }, root), "last day fits in scrolled body")
        await evaluate(root => document.querySelector(root + ' [data-calendar-day="2027-05-31"]').focus(), root)
        await controls.key("ArrowLeft")
        await waitFor(() => evaluate(() => document.activeElement?.dataset.calendarDay === "2027-05-30"),
            "keyboard focus moves to the previous day")
    })
})

test("Dashboard calendar reports the 100-request limit and retries from the first page in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable", timeout: 55_000,
}, async () => {
    const tile = dashboardItem(160, "Busy calendar", "calendar",
        gridRect(0, 0, 4, 4), gridRect(0, 0, 4, 4), gridRect(0, 0, 2, 4), "event")
    Object.assign(tile, { filter_tags: [id(1)], filter_match: "any" })
    const { fixture } = editableDashboardFixture([tile])
    const cursors = []
    let recover = false
    fixture.shortcutResponse = (send, route, url) => {
        if (route !== "/events/occurrences" || !url.searchParams.has("tags")) return false
        cursors.push(url.searchParams.get("cursor"))
        const start = url.searchParams.get("range_start")
        send(recover || cursors.length > 1 ? [] : [{
            event_id: id(780), start_time: start, end_time: null, title: "Partial result",
            tags: [id(1)], reminders: [], timezone: "UTC",
        }], 200, recover
            ? { "X-Has-More": "false" } : { "X-Has-More": "true", "X-Next-Cursor": String(cursors.length) })
        return true
    }
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        await ui.text("Could not load the full month. Try narrower filters or retry.")
        assert.equal(cursors.length, 100)
        assert.equal(await evaluate(() => document.querySelector("[data-calendar-day]")), null)
        const measure = () => evaluate(() => {
            const body = document.querySelector("[data-calendar-scroll]")
            return [body.scrollHeight, body.clientHeight, body.scrollWidth, body.clientWidth]
        })
        const errorSize = await measure()
        recover = true
        await ui.click("Retry")
        await waitFor(() => evaluate(() => !!document.querySelector('[data-calendar-day][aria-label$=", 0 events"]')),
            "loaded empty month after retry")
        assert.deepEqual(await measure(), errorSize)
        assert.equal(cursors.length, 101)
        assert.equal(cursors.at(-1), null)
    })
})

test("desktop and mobile navigation open each item creation modal in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 45_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    await withReliabilityBrowser(fixture.middleware, async ({ command, evaluate }, libraryUrl) => {
        const dialog = '[data-slot="dialog-content"]'
        const menu = '[data-slot="dropdown-menu-content"][data-open]'
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el =>
                el.getClientRects().length && (label == null || el.textContent.trim() === label))
            if (!element || element.disabled) return false
            element.click()
            return true
        }, selector, label), label ?? selector)
        const items = [["Note", "Create Note"], ["Quiz", "Create Quiz"], ["File", "Upload File"], ["Event", "Create Event"]]

        await command("Page.navigate", { url: new URL("/", libraryUrl).href })
        for (const width of [1024, 390]) {
            await command("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
            for (const [label, title] of items) {
                const mobile = width === 390
                if (mobile) await click('header button[aria-label="Navigation menu"]', null)
                await click(mobile ? `${menu} [role="menuitem"]` : "header button", label)
                await waitFor(() => evaluate((dialog, title) =>
                    document.querySelector(`${dialog} [data-slot="dialog-title"]`)?.textContent === title, dialog, title), title)
                assert.equal(await evaluate(menu => !!document.querySelector(menu), menu), false)
                await click(`${dialog} button`, "Cancel")
                await waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "creation modal closed")
                assert.equal(await evaluate(() => location.pathname), "/")
            }
        }
    })
})

async function assertButtonRadius(evaluate, scope = "body") {
    const measurements = await evaluate(scope => {
        const root = document.documentElement
        const original = root.className
        const reference = document.createElement("span")
        reference.className = "rounded-md"
        document.body.append(reference)
        const results = []
        try {
            for (const theme of ["light", "dark"]) {
                root.classList.remove("light", "dark")
                root.classList.add(theme)
                const expected = getComputedStyle(reference).borderTopLeftRadius
                const buttons = [...document.querySelector(scope).querySelectorAll('button:not([role="switch"], [role="checkbox"]), a[data-slot="button"]')]
                    .filter(el => el.getClientRects().length && !el.closest(".tsqd-parent-container"))
                if (!buttons.length) results.push(`No visible buttons in ${scope}`)
                for (const el of buttons) {
                    const style = getComputedStyle(el)
                    if (style.borderTopLeftRadius !== expected || style.borderBottomRightRadius !== expected) {
                        results.push(`${theme} ${el.getAttribute("aria-label") || el.textContent.trim() || el.dataset.slot} has radius ${style.borderTopLeftRadius}`)
                    }
                }
            }
        } finally {
            root.className = original
            reference.remove()
        }
        return results
    }, scope)
    assert.deepEqual(measurements, [])
}

async function captureFormDesign(command, evaluate, screen) {
    if (!designScreenshots) return
    const original = await evaluate(() => {
        const devtools = document.querySelector(".tsqd-parent-container")
        if (devtools) devtools.hidden = true
        return document.documentElement.className
    })
    try {
        for (const [size, width, height] of [["mobile", 390, 844], ["desktop", 1120, 900]]) {
            await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false })
            for (const theme of ["light", "dark"]) {
                await evaluate(theme => {
                    document.documentElement.classList.remove("light", "dark")
                    document.documentElement.classList.add(theme)
                    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                }, theme)
                await sleep(175)
                const { data } = await command("Page.captureScreenshot", { format: "png" })
                await writeFile(path.join(designScreenshots, `${screen}-${size}-${theme}.png`), Buffer.from(data, "base64"))
            }
        }
    } finally {
        await command("Emulation.clearDeviceMetricsOverride")
        await evaluate(original => {
            document.documentElement.className = original
            const devtools = document.querySelector(".tsqd-parent-container")
            if (devtools) devtools.hidden = false
        }, original)
    }
}

test("shared pickers, modal cancellation, and authentication transitions in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 65_000,
}, async () => {
    const fixture = makeFixture()
    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { evaluate, command } = browser
        const heading = text => evaluate(text => !![...document.querySelectorAll("h1")].find(el => el.textContent === text), text)
        const click = selector => waitFor(() => evaluate(selector => {
            const el = document.querySelector(selector)
            if (!el || el.disabled) return false
            el.click()
            return true
        }, selector), selector)
        const text = (selector, value, act = false) => evaluate((selector, value, act) => {
            const el = [...document.querySelectorAll(selector)].find(element => element.textContent.trim() === value)
            if (!el || el.disabled) return false
            if (act) el.click()
            return true
        }, selector, value, act)
        const clickText = (selector, value) => waitFor(() => text(selector, value, true), value)
        const input = (selector, value) => waitFor(() => evaluate((selector, value) => {
            const el = document.querySelector(selector)
            if (!el || el.disabled) return false
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value)
            el.dispatchEvent(new Event("input", { bubbles: true }))
            return true
        }, selector, value), selector)
        const dialogs = () => evaluate(() => document.querySelectorAll('[data-slot="dialog-content"]').length)
        const search = '[role=dialog] [aria-label="Search tags"]'
        const options = '[role=dialog] [role=option]'
        const openFilter = async () => {
            await click('[aria-label="Filters"]')
            await waitFor(() => evaluate(() => {
                const entry = [...document.querySelectorAll("[role=menuitem]")].find(el => /^Tags \(\d+\)$/.test(el.textContent))
                if (!entry) return false
                entry.click()
                return true
            }), "Tags filter option")
            await waitFor(dialogs, "tag filter dialog")
        }
        const close = async () => {
            await click('[role=dialog] [data-slot="dialog-close"]')
            await waitFor(async () => !(await dialogs()), "closed filter dialog")
        }
        const authChecks = () => fixture.requests.filter(request => request.route === "/auth/user" && !request.reminderCheck).length
        const startProbe = async name => {
            await evaluate(name => {
                window.reliabilityProbes ??= {}
                void window.reliabilitySession.api("/fixture-protected/" + name).catch(async response => {
                    window.reliabilityProbes[name] = { status: response.status, detail: (await response.json()).detail }
                })
            }, name)
            await waitFor(() => fixture.probes.has(name), "protected request " + name)
        }
        const assertProbe = async name => {
            const result = await waitFor(() => evaluate(name => window.reliabilityProbes[name], name), "protected response " + name)
            assert.deepEqual(result, { status: 401, detail: name })
        }

        await command("Page.navigate", { url: libraryUrl })
        await waitFor(() => text("[role=alert]", "Could not verify your session."), "transient initial failure")
        assert.equal(await evaluate(() => location.pathname), "/library")
        fixture.authStatus = 200
        await clickText("button", "Retry")
        await waitFor(() => heading("Library"), "verified Library")
        await assertButtonRadius(evaluate)

        await openFilter()
        await waitFor(() => evaluate(selector => document.querySelectorAll(selector).length === 30, options), "immediate suggestions")
        const transparent = "rgba(0, 0, 0, 0)"
        const backgrounds = () => evaluate(selector => [...document.querySelectorAll(selector)].map(el => ({
            selected: el.dataset.selected === "true",
            color: getComputedStyle(el).backgroundColor,
        })), options)
        assert.ok((await backgrounds()).every(row => row.color === transparent))
        assert.equal(await evaluate(selector => getComputedStyle(document.querySelector(selector)
            .closest("[cmdk-group]")).borderTopWidth, options), "1px")

        await clickText("button", "Load more")
        await waitFor(() => text(options, "Late tag"), "late tag suggestion")
        const point = await evaluate(selector => {
            const row = [...document.querySelectorAll(selector)].find(el => el.textContent.trim() === "Late tag")
            row.scrollIntoView({ block: "nearest" })
            const { x, y, width, height } = row.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        }, options)
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
        await waitFor(async () => (await backgrounds()).at(-1).color !== transparent, "hover highlight")
        assert.equal((await backgrounds()).filter(row => row.color !== transparent).length, 1)
        await command("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point })
        await command("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point })
        await waitFor(() => evaluate(id => new URLSearchParams(location.search).get("tags") === id, id(33)), "immediate URL filter")
        await input(search, "Twin")
        await waitFor(() => evaluate(selector => [...document.querySelectorAll(selector)].map(el => el.textContent.trim())
            .filter(label => label.startsWith("Twin") && label.includes("·")).length === 2, options), "duplicate labels")
        assert.equal(await evaluate(() => !!document.querySelector('[aria-label^="Remove Late tag"]')), true)
        assert.equal(await evaluate(selector => [...document.querySelectorAll(selector)].some(el => el.textContent.includes("Create")), options), false)
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 })
        await evaluate(selector => document.querySelector(selector).focus(), search)
        await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 })
        await waitFor(async () => (await backgrounds()).some(row => row.selected && row.color !== transparent), "keyboard highlight")
        assert.equal((await backgrounds()).filter(row => row.color !== transparent).length, 1)
        await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
        await waitFor(() => evaluate(() => new URLSearchParams(location.search).getAll("tags").length === 2), "keyboard selection")
        await close()

        await click('[role="switch"]')
        await clickText("button", "Topic 0")
        await waitFor(() => text('[data-slot="dialog-title"]', "Edit Tag"), "tag detail modal")
        await assertButtonRadius(evaluate, '[role="dialog"]')
        await click('[aria-label="Pick color"]')
        await click('[aria-label="Blue #3b82f6"]')
        assert.equal(await evaluate(() => document.getElementById("edit-tag-color").value), "#3b82f6")
        await input("#edit-tag-color", "#123abc")
        assert.equal(await evaluate(() => document.querySelector('[aria-label="Pick color"] span').style.backgroundColor), "rgb(18, 58, 188)")
        assert.equal(await evaluate(() => !!document.querySelector('[role="dialog"] input[type="color"]')), false)
        await clickText('[role=dialog] button', "Cancel")
        await waitFor(async () => !(await dialogs()), "tag modal closed")
        await click('[role="switch"]')

        await click('[aria-label="Add item"]')
        await clickText("[role=menuitem]", "Note")
        await waitFor(dialogs, "note creation modal")
        await assertButtonRadius(evaluate, '[role="dialog"]')
        const linkSearch = '[role=dialog] [placeholder="Search items to link..."]'
        await input(linkSearch, "Fixture")
        await waitFor(() => evaluate(() => {
            const option = [...document.querySelectorAll("[role=option]")].find(el => el.textContent.includes("Fixture link"))
            if (!option) return false
            option.click()
            return true
        }), "link selection")
        assert.equal(await evaluate(selector => document.querySelector(selector).value, linkSearch), "")
        await input(search, "Fresh tag")
        await clickText(options, "Create “Fresh tag”")
        await waitFor(() => fixture.creation, "dispatched inline tag write")
        await clickText('[role=dialog] button', "Cancel")
        await waitFor(async () => !(await dialogs()), "canceled note form")
        fixture.creation()
        await openFilter()
        await input(search, "Fresh tag")
        await waitFor(() => text(options, "Fresh tag"), "tag creation survived modal closure")
        await close()

        await clickText("button", "alice note")
        await waitFor(() => fixture.details.length === 1, "pending private detail")
        fixture.authStatus = 503
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "unavailable")
        assert.equal(await dialogs(), 1)
        fixture.authStatus = 200
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "verified")
        assert.equal(await dialogs(), 1)
        assert.equal(fixture.details.length, 1)

        fixture.authStatus = 503
        fixture.holdChecks = true
        for (const name of ["first", "concurrent", "staggered"]) await startProbe(name)
        const checksBefore = authChecks()
        fixture.probes.get("first")()
        await waitFor(() => fixture.heldChecks.length === 1, "verification after protected 401")
        fixture.probes.get("concurrent")()
        // An explicit refresh shares the pending check instead of canceling it.
        await evaluate(() => { window.pendingRefresh = window.reliabilitySession.refreshUser() })
        assert.equal(authChecks(), checksBefore + 1)
        fixture.heldChecks[0].release()
        assert.equal(await evaluate(() => window.pendingRefresh), "unavailable")
        for (const name of ["first", "concurrent"]) await assertProbe(name)
        fixture.probes.get("staggered")()
        await assertProbe("staggered")
        assert.equal(authChecks(), checksBefore + 1)
        assert.equal(await dialogs(), 1)
        assert.equal(await heading("Library"), true)

        await startProbe("old-account")
        fixture.holdChecks = false
        fixture.authStatus = 200
        fixture.owner = "bob"
        assert.equal(await evaluate(() => window.reliabilitySession.refreshUser()), "verified")
        await waitFor(() => text("button", "bob note"), "new account Library")
        await waitFor(() => fixture.details[0].closed, "old account detail aborted")
        fixture.details[0].release()
        assert.equal(await dialogs(), 0)
        assert.equal(await text("button", "alice note"), false)
        const checksInNewSession = authChecks()
        fixture.probes.get("old-account")()
        await assertProbe("old-account")
        assert.equal(authChecks(), checksInNewSession)

        await clickText("button", "bob note")
        await waitFor(() => fixture.details.length === 2, "note detail for save")
        fixture.details[1].release()
        await click('[role=dialog] [role=switch]')
        await input("#edit-note-title", "Edited note")
        await clickText("[role=dialog] button", "Save changes")
        await waitFor(() => text('[data-slot="toast-title"]', "Could not confirm note update"), "operation error for verified session")
        assert.equal(authChecks(), checksInNewSession + 1)
        assert.equal(await dialogs(), 1)

        fixture.authStatus = 401
        await clickText("[role=dialog] button", "Save changes")
        await waitFor(() => heading("Login"), "confirmed expiration after save")
        assert.equal(authChecks(), checksInNewSession + 2)
        assert.equal(await dialogs(), 0)
        await waitFor(async () => !(await text('[data-slot="toast-title"]', "Could not confirm note update")), "obsolete toast cleared")
        assert.equal(fixture.requests.filter(request => request.route.startsWith("/notes/") && request.method === "PATCH").length, 2)

        fixture.loginStatus = 401
        await input('input[name="username"]', "bob")
        await input('input[name="password"]', "fixture-password")
        await clickText("button", "Login")
        await waitFor(() => text('form [role="alert"]', "Wrong password or username"), "invalid sign-in feedback")
        assert.equal(authChecks(), checksInNewSession + 2)
        fixture.loginStatus = 200
        await clickText("button", "Login")
        await waitFor(() => text("[role=alert]", "Signed in, but your session could not be verified."), "post-login verification retry")
        fixture.authStatus = 200
        await clickText("button", "Retry verification")
        await waitFor(() => evaluate(() => location.pathname === "/"), "verified sign-in")
        assert.equal(fixture.requests.filter(request => request.route === "/auth/login").length, 2)
        await command("Page.navigate", { url: libraryUrl })
        await clickText("button", "bob note")
        await waitFor(() => fixture.details.length === 3, "pending detail before logout")
        await evaluate(() => window.reliabilitySession.logout())
        await waitFor(() => heading("Login"), "signed-out route")
        await waitFor(() => fixture.details[2].closed, "detail aborted on logout")
        fixture.details[2].release()
        assert.equal(await dialogs(), 0)

        fixture.authStatus = 200
        await command("Page.navigate", { url: new URL("/settings", libraryUrl).href })
        await clickText("button", "Delete")
        await waitFor(dialogs, "account deletion dialog")
        await input("#delete-account-password", "fixture-password")
        await clickText("[role=dialog] button[type=submit]", "Delete account")
        await waitFor(() => text("[role=status]", "Account deleted."), "account deletion redirect")
        assert.equal(await dialogs(), 0)

        fixture.authStatus = 200
        await command("Page.navigate", { url: libraryUrl })
        await waitFor(() => heading("Library"), "verified Library before unmount")
        fixture.holdChecks = true
        await startProbe("unmount")
        fixture.probes.get("unmount")()
        await waitFor(() => fixture.heldChecks.length === 2, "verification before unmount")
        await evaluate(() => window.unmountReliabilityApp())
        await waitFor(() => fixture.heldChecks[1].closed, "verification aborted on unmount")
        await assertProbe("unmount")
        const checksAfterUnmount = authChecks()
        await startProbe("disposed")
        fixture.probes.get("disposed")()
        await assertProbe("disposed")
        assert.equal(authChecks(), checksAfterUnmount)
    })
})

test("question builder protects drafts and reconciles versioned saves in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 90_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 401
    const formId = id(2058)
    const formPath = "/forms/" + formId
    let form = { id: formId, title: "Builder quiz", type: "form", tags: [], time_to_finish: 90,
        questions: [], questions_version: 1, created_at: stamp, updated_at: stamp }
    let formReads = 0, failReadback = false, commitWithError = false, resultCount = 2
    const puts = []
    let holdWrite = false, releaseWrite

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const send = (payload, status = 200) => {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(JSON.stringify(payload))
        }
        if (route === "/library") return send({ items: [form], has_more: false })
        if (route === formPath) {
            formReads++
            return failReadback ? send({ detail: "Read failed" }, 503) : send(form)
        }
        if (route === formPath + "/responses") {
            const items = [80, 50].slice(0, resultCount).map((score, index) => ({
                id: id(2060 - index), form_id: formId, score, earned_points: null, max_points: null,
                finish_time: null, created_at: stamp,
            }))
            return send({ items, has_more: false, next_cursor: null, results_revision: form.questions_version })
        }
        if (route !== formPath + "/questions") return fixture.middleware(req, res, next)
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            const input = JSON.parse(body)
            puts.push(input)
            if (input.expected_questions_version !== form.questions_version) {
                return send({ detail: { questions_version: form.questions_version } }, 409)
            }
            if (!sameQuestions(form.questions, input.questions)) {
                if (resultCount && !input.confirm) return send({ detail: { confirmation_required: true, result_count: resultCount } }, 409)
                resultCount = 0
                form = { ...form, questions: input.questions.map(question => ({ ...question, created_at: stamp, updated_at: stamp })),
                    questions_version: form.questions_version + 1 }
            }
            const respond = () => commitWithError ? send({ detail: "Cleanup unavailable" }, 503) : send(form)
            if (holdWrite) releaseWrite = respond
            else respond()
        })
    }

    await withReliabilityBrowser(middleware, async ({ command, evaluate }, libraryUrl) => {
        const builderPath = formPath + "/questions"
        const go = path => command("Page.navigate", { url: new URL(path, libraryUrl).href })
        const at = pathname => evaluate(pathname => location.pathname === pathname, pathname)
        const text = (selector, value) => evaluate((selector, value) =>
            [...document.querySelectorAll(selector)].some(element => element.textContent.trim() === value), selector, value)
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el =>
                (label === undefined || label === null || el.textContent.trim() === label) && !el.matches(":disabled"))
            if (!element) return false
            element.click()
            return true
        }, selector, label), `click ${label ?? selector}`)
        const modal = title => waitFor(() => text('[data-slot="dialog-title"]', title), title)
        const closed = () => waitFor(() => evaluate(() => !document.querySelector('[data-slot="dialog-content"]')), "dialog closed")
        const fill = (selector, value) => waitFor(() => evaluate((selector, value) => {
            const field = document.querySelector(selector)
            if (!field || field.matches(":disabled")) return false
            const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(proto, "value").set.call(field, value)
            field.dispatchEvent(new Event("input", { bubbles: true }))
            return true
        }, selector, value), selector)
        const card = id => `main #builder-question-${id}`
        const titleInput = id => `${card(id)} > fieldset > label input`
        const questionTitle = "main ol > li:first-child > fieldset > label input"
        const answer = (id, index) => `${card(id)} [aria-label="Answer ${index}"]`
        const choose = (id, type) => evaluate((selector, type) => {
            const select = document.querySelector(selector)
            select.value = type
            select.dispatchEvent(new Event("change", { bubbles: true }))
        }, `${card(id)} select`, type)
        const add = '[aria-label="Add question"]'
        const addQuestion = () => click(add)
        const draftTitle = () => evaluate(selector => document.querySelector(selector)?.value, questionTitle)
        const save = () => click("main button", "Save questions")
        const takeTestIsDisabled = () => text("main header button:disabled", "Take quiz")
        const build = () => click('[role=dialog] button', "Edit questions")
        const builderReady = () => waitFor(() => evaluate(selector => !!document.querySelector(selector), add), "builder loaded")
        const unloadIsBlocked = () => evaluate(() =>
            !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))
        const signup = () => waitFor(() => at("/register"), "public register route")

        await go(builderPath)
        await waitFor(() => at("/login"), "guest builder redirect")
        assert.equal(formReads, 0)
        await click("button", "Register")
        await signup()
        await go("/settings/change/password")
        await waitFor(() => at("/login"), "guest change-password redirect")

        fixture.authStatus = 200
        await go("/library?q=Builder&sort=title#forms")
        await click('button[aria-label="Open quiz Builder quiz"]')
        await modal("Builder quiz")
        await waitFor(() => text('[role=dialog] dd', "65%"), "results before editing questions")
        await click('[role=dialog] ' + itemViewSwitch)
        await fill('[role=dialog] input[name=title]', "Unsaved metadata")
        await evaluate(() => {
            window.confirm = message => {
                window.confirmMessage = message
                return !!window.acceptDiscard
            }
        })
        await build()
        await waitFor(() => evaluate(() => !!window.confirmMessage), "dirty metadata guard")
        assert.equal(await at("/library"), true)
        assert.equal(await evaluate(() => document.querySelector('[role=dialog] input[name=title]').value), "Unsaved metadata")
        await evaluate(() => { window.acceptDiscard = true })
        await build()
        await closed()
        await builderReady()
        assert.equal(await at(builderPath), true)
        assert.equal(await unloadIsBlocked(), false)
        assert.equal(await takeTestIsDisabled(), true)

        assert.equal(await evaluate(() => document.querySelectorAll("main ol > li").length), 0)
        await addQuestion()
        await save()
        await waitFor(() => text("[role=alert]", "Enter a question title from 1 to 300 characters."), "incomplete question rejected")
        assert.equal(puts.length, 0)
        await fill(titleInput(1), "Single question")
        await fill(answer(1, 1), "First")
        await fill(answer(1, 2), "Second")
        await click('[aria-label="Option 2 is correct"]')
        await click('[aria-label="Move option 2 up"]')
        assert.equal(await evaluate(() => document.querySelector('[aria-label="Option 1 is correct"]').checked), true)

        await addQuestion()
        await addQuestion()
        await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 620, deviceScaleFactor: 1, mobile: false })
        try {
            await evaluate(() => {
                document.querySelector("main > section").scrollTop = 0
            })
            await save()
            await waitFor(() => evaluate(() => {
                const container = document.querySelector("main > section")
                const card = document.querySelector("#builder-question-2")
                const header = container.querySelector("header")
                const heading = card.querySelector("h2")
                return container.scrollTop > 0 && container.scrollWidth <= container.clientWidth &&
                    heading.getBoundingClientRect().top >= header.getBoundingClientRect().bottom &&
                    document.activeElement === card.querySelector("input[data-slot=input]") &&
                    document.querySelectorAll("main ol > li").length === 3
            }), "first invalid card scrolled into view and focused")
        } finally {
            await command("Emulation.clearDeviceMetricsOverride")
        }
        assert.equal(puts.length, 0)
        await fill(titleInput(2), "Multiple question")
        await choose(2, "multiple_choice")
        await fill(answer(2, 1), "One")
        await fill(answer(2, 2), "Two")
        await click(`${card(2)} [aria-label="Add a description for answer 1"]`)
        await fill(`${card(2)} textarea`, "Optional detail")
        await click(`${card(2)} [aria-label="Option 1 is correct"]`)
        await click(`${card(2)} [aria-label="Option 2 is correct"]`)
        await captureFormDesign(command, evaluate, "question-builder")
        await click(`${card(2)} button`, "Add option")
        assert.equal(await evaluate(selector => document.querySelector(selector).disabled, `${card(2)} option[value="true_false"]`), true)
        await click(`${card(2)} [aria-label="Remove option 3"]`)
        await fill(titleInput(3), "True false question")
        await choose(3, "true_false")
        await fill(answer(3, 1), "True")
        await fill(answer(3, 2), "False")
        await click(`${card(3)} [aria-label="Option 1 is correct"]`)
        assert.equal(await text(`${card(3)} button`, "Add option"), false)
        assert.equal(await evaluate(() => {
            const fieldset = document.querySelector("#builder-question-3 > fieldset")
            return fieldset.querySelector("h2")?.id === fieldset.getAttribute("aria-labelledby") && !fieldset.querySelector(":scope > legend")
        }), true)
        await evaluate(() => {
            const rows = document.querySelectorAll("main ol li")
            const dataTransfer = new DataTransfer()
            rows[2].querySelector("[draggable]").dispatchEvent(new DragEvent("dragstart", { dataTransfer, bubbles: true }))
            rows[0].dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }))
        })
        assert.equal(await unloadIsBlocked(), true)
        await click("main a", "Back")
        await modal("Discard unsaved questions?")
        await click('[role=dialog] button', "Cancel")
        await closed()
        assert.equal(await at(builderPath), true)
        assert.equal(await draftTitle(), "True false question")

        await save()
        await modal("Save and delete existing results?")
        assert.equal(await text('[data-slot="dialog-description"]', "Saving permanently deletes 2 results and invalidates active attempts."), true)
        await click('[role=dialog] button', "Cancel")
        assert.deepEqual(puts.map(request => request.confirm), [false])
        await save()
        await modal("Save and delete existing results?")
        holdWrite = true
        await click('[role=dialog] button', "Save and delete results")
        await waitFor(() => releaseWrite, "confirmed save is pending")
        assert.equal(await takeTestIsDisabled(), true)
        releaseWrite()
        releaseWrite = undefined
        holdWrite = false
        await closed()
        await waitFor(async () => !(await unloadIsBlocked()), "verified save")
        assert.equal(await at(builderPath), true)
        assert.deepEqual(puts[2], { ...puts[1], confirm: true })
        assert.deepEqual(puts[2].questions.map(({ id, input_type }) => [id, input_type]), [[3, "true_false"], [1, "single_choice"], [2, "multiple_choice"]])
        assert.deepEqual(puts[2].questions[1].options.map(option => option.id), [2, 1])
        assert.deepEqual(puts[2].questions[1].correct_options, [2])
        assert.equal(puts[2].questions[2].options[0].description, "Optional detail")
        await click("main header button", "Take quiz")
        await waitFor(() => at(formPath + "/test"), "builder opens the test route after saving")
        await waitFor(() => text("main p", "Time limit 1:30. The clock starts when you begin."), "test uses saved metadata")
        await click("main a", "Back")
        await builderReady()
        await click("main a", "Back")
        await waitFor(() => evaluate(() => location.pathname === "/library" &&
            location.search === "?q=Builder&sort=title" && location.hash === "#forms"), "originating Library URL")
        await click('button[aria-label="Open quiz Builder quiz"]')
        await modal("Builder quiz")
        await waitFor(() => text('[role=dialog] p', "Not taken yet"), "question changes cleared the modal statistics")
        assert.equal(await text('[role=dialog] dd', "3"), true)
        await build()
        await builderReady()
        assert.equal(await draftTitle(), "True false question")
        assert.equal(await text("main header button:not(:disabled)", "Take quiz"), true)

        await fill(questionTitle, "Committed with error")
        await waitFor(takeTestIsDisabled, "draft edits disable Take quiz")
        commitWithError = true
        failReadback = true
        await save()
        await waitFor(() => text("main button", "Check saved questions"), "unknown outcome prevents resubmission")
        assert.equal(await takeTestIsDisabled(), true)
        assert.equal(await draftTitle(), "Committed with error")
        assert.equal(puts.length, 4)
        commitWithError = false
        failReadback = false
        await click("main button", "Check saved questions")
        await waitFor(() => text("main button", "Finish cleanup"), "readback found committed questions")
        assert.equal(await takeTestIsDisabled(), true)
        assert.equal(puts.length, 4)
        await click("main button", "Finish cleanup")
        await waitFor(async () => !(await text("main button", "Finish cleanup")), "cleanup verified")
        assert.equal(await text("main header button:not(:disabled)", "Take quiz"), true)
        assert.deepEqual(puts[4], { ...puts[3], expected_questions_version: 3 })

        await fill(questionTitle, "Stale draft")
        form = { ...form, questions_version: 4, questions: [{ ...form.questions[0], title: "Remote update" }, ...form.questions.slice(1)] }
        await save()
        await click("main button", "Load latest questions")
        await modal("Load the latest questions?")
        await click('[role=dialog] button', "Cancel")
        assert.equal(await draftTitle(), "Stale draft")
        await click("main button", "Load latest questions")
        await click('[role=dialog] button', "Discard draft and reload")
        await waitFor(async () => (await draftTitle()) === "Remote update", "latest version explicitly loaded")

        for (let count = 0; count < 3; count++) await click('[aria-label="Remove question 1"]')
        holdWrite = true
        await save()
        await waitFor(() => releaseWrite, "empty save dispatched")
        await click("header a", "Settings")
        await modal("Questions are being checked")
        await click('[role=dialog] button', "Stay here")
        releaseWrite()
        await waitFor(async () => !(await unloadIsBlocked()), "empty save completed")
        assert.equal(await takeTestIsDisabled(), true)
        holdWrite = false
        assert.deepEqual(puts.at(-1), { expected_questions_version: 4, questions: [], confirm: false })
        await click("header a", "Settings")
        await waitFor(() => at("/settings"), "authenticated settings")
        await click("main button", "Change password")
        await waitFor(() => at("/settings/change/password"), "protected change-password route")
        await evaluate(() => history.back())
        await waitFor(() => at("/settings"), "Back to settings")
        await evaluate(() => history.back())
        await builderReady()
        await evaluate(() => history.forward())
        await waitFor(() => at("/settings"), "Forward to settings")

        await go(builderPath)
        await builderReady()
        assert.equal(await evaluate(() => document.querySelector("main a").getAttribute("href")), "/library")
        await addQuestion()
        await evaluate(() => {
            window.confirm = message => {
                window.confirmMessage = message
                return false
            }
        })
        await click('header button:has([data-slot="avatar"])')
        await click("[role=menuitem]", "Logout")
        await waitFor(() => evaluate(() => window.confirmMessage?.includes("log out")), "dirty logout warning")
        assert.equal(fixture.requests.filter(request => request.route === "/auth/logout").length, 0)
        fixture.authStatus = 401
        await evaluate(() => window.reliabilitySession.refreshUser())
        await waitFor(() => at("/login"), "session expiry leaves dirty builder")
        await closed()

        fixture.authStatus = 200
        await go("/forms/" + id(2051) + "/questions")
        await waitFor(() => text("[role=alert]", "This quiz is unavailable."), "inaccessible form does not open an editor")
        await go("/forms/" + formId.toUpperCase() + "/questions")
        await builderReady()
        await addQuestion()
        await evaluate(() => { window.confirm = () => true })
        await click('header button:has([data-slot="avatar"])')
        await click("[role=menuitem]", "Logout")
        await waitFor(() => at("/login"), "confirmed logout leaves dirty builder")
        assert.equal(fixture.requests.filter(request => request.route === "/auth/logout").length, 1)
    })
})

test("test taking preserves answers and makes abandonment win over the countdown in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 95_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 401
    const formId = id(3001)
    const emptyId = id(3002)
    const formPath = "/forms/" + formId
    const makeOption = (id, answer, description = null) => ({ id, answer, description })
    const questions = [
        { id: 22, title: "Choose two", input_type: "multiple_choice",
            options: [makeOption(8, "Beta", "This is the answer description."), makeOption(3, "Alpha"), makeOption(1, "Gamma")] },
        { id: 10, title: "Is this true?", input_type: "true_false", options: [makeOption(2, "False"), makeOption(1, "True")] },
        { id: 40, title: "Choose one", input_type: "single_choice", options: [makeOption(9, "Second"), makeOption(4, "First")] },
    ]
    const form = {
        id: formId, title: "Test quiz", type: "form", tags: [], description: null, time_to_finish: null,
        questions, questions_version: 2, created_at: stamp, updated_at: stamp,
    }
    const empty = { ...form, id: emptyId, title: "Empty quiz", questions: [] }
    const starts = [], submissions = [], deletions = []
    const savedAttempts = new Set()
    let duration = null, holdDelete = false, rejectFirst = false, submitError, releaseDelete

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const send = (payload, status = 200) => {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(status === 204 ? undefined : JSON.stringify(payload))
        }
        if (route === "/library") return send({ items: [empty, form], has_more: false })
        if (route === formPath || route === "/forms/" + emptyId) return send(route === formPath ? form : empty)
        if (route === formPath + "/responses" || route === "/forms/" + emptyId + "/responses") {
            const items = route === formPath + "/responses" ? [...savedAttempts].reverse().map(attemptId => ({
                id: attemptId, form_id: formId, earned_points: 2, max_points: 3, score: 66.67,
                finish_time: 65, created_at: stamp,
            })) : []
            return send({ items, has_more: false, next_cursor: null, results_revision: 1 })
        }
        if (route === "/forms/" + emptyId + "/attempts") return send({ detail: "No questions" }, 409)
        if (route === formPath + "/attempts" && req.method === "POST") {
            const now = Date.now()
            const current = {
                attempt_id: id(3100 + starts.length), form_id: formId, title: form.title, description: "Test description",
                questions_version: 2, started_at: new Date(now).toISOString(),
                deadline: duration === null ? null : new Date(now + duration).toISOString(),
                expires_at: new Date(now + (duration === null ? 86_400_000 : duration + 10_000)).toISOString(), questions,
            }
            starts.push(current)
            return send(current, 201)
        }
        const attempt = starts.find(item => route.startsWith(formPath + "/attempts/" + item.attempt_id))
        if (!attempt) return fixture.middleware(req, res, next)
        if (req.method === "DELETE") {
            deletions.push(attempt.attempt_id)
            if (holdDelete) {
                releaseDelete = (status = 204) => send({}, status)
                return
            }
            return send(null, 204)
        }
        let body = ""
        req.on("data", chunk => { body += chunk })
        req.on("end", () => {
            const replay = savedAttempts.has(attempt.attempt_id)
            const receivedAt = Date.now()
            submissions.push({ attemptId: attempt.attempt_id, body: JSON.parse(body), receivedAt })
            if (submitError) return send({ detail: submitError.detail, code: submitError.code }, submitError.status)
            if (!replay && receivedAt >= Date.parse(attempt.expires_at)) return send({ detail: "Attempt expired" }, 410)
            savedAttempts.add(attempt.attempt_id)
            if (rejectFirst && !replay) return send({ detail: "Result written but acknowledgement lost" }, 503)
            const review = questions.map((question, index) => ({
                ...question, correct_options: [question.options[0].id],
                selected_option_ids: submissions.at(-1).body.answers.find(answer => answer.question_id === question.id)?.option_ids ?? [],
                earned_points: index < 2 ? 1 : 0, max_points: 1,
            }))
            send({
                id: attempt.attempt_id, form_id: formId, earned_points: 2, max_points: 3, score: 66.67,
                finish_time: 65, created_at: stamp, questions: review,
            }, replay ? 200 : 201)
        })
    }

    await withReliabilityBrowser(middleware, async ({ command, evaluate }, libraryUrl) => {
        const testPath = formPath + "/test"
        const go = path => command("Page.navigate", { url: new URL(path, libraryUrl).href })
        const at = pathname => evaluate(pathname => location.pathname === pathname, pathname)
        const text = (selector, label) => evaluate((selector, label) =>
            [...document.querySelectorAll(selector)].some(element => element.textContent.trim() === label), selector, label)
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el =>
                (label == null || el.textContent.trim() === label) && !el.matches(":disabled") && el.getClientRects().length)
            if (!element) return false
            element.click()
            return true
        }, selector, label), `click ${label ?? selector}`)
        const dialog = title => waitFor(() => text('[data-slot="dialog-title"]', title), title)
        const main = label => click("main button", label)
        const dialogButton = label => click('[role="dialog"] button', label)
        const back = () => click("main a", "Back")
        const question = title => waitFor(() => text('fieldset[data-active] [data-slot="test-question-title"]', title), title)
        const progress = () => evaluate(() =>
            [...document.querySelectorAll('[aria-label="Question progress"] div[aria-hidden] > span > span')].map(el => el.style.width))
        const begin = () => main("Begin quiz")
        const hasTimer = () => evaluate(() => !!document.querySelector('[role="timer"]'))
        const choose = id => click(`fieldset[data-active] input[value="${id}"]`)
        const selection = () => evaluate(() => [...document.querySelectorAll("fieldset[data-active] input:checked")].map(el => el.value))
        const completed = () => waitFor(() => text("main h2", "Quiz complete"), "completion summary")
        const unloadIsBlocked = () => evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))
        const loggedOut = () => fixture.requests.filter(request => request.route === "/auth/logout").length
        const startFromLibrary = async () => {
            await click('button[aria-label="Open quiz Test quiz"]')
            await dialog("Test quiz")
            if (savedAttempts.size) {
                const formatted = await evaluate(() => new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 2 }).format(66.67) + "%")
                await waitFor(() => evaluate(formatted =>
                    [...document.querySelectorAll('[role="dialog"] dl dd')].filter(value => value.textContent === formatted).length === 2,
                formatted), "modal statistics refreshed after completing a test")
            } else {
                await waitFor(() => text('[role="dialog"] p', "Not taken yet"), "no completed tests yet")
            }
            await dialogButton("Take quiz")
            await waitFor(() => at(testPath), "test route")
        }
        const pastDeadline = async attempt => {
            await sleep(Math.max(0, Date.parse(attempt.deadline) - Date.now() + 350))
            await evaluate(() => window.dispatchEvent(new Event("focus")))
        }

        await go(testPath)
        await waitFor(() => at("/login"), "guest is redirected")
        assert.equal(starts.length, 0)
        fixture.authStatus = 200
        await go("/library?q=quiz")
        await click('button[aria-label="Open quiz Empty quiz"]')
        await dialog("Empty quiz")
        assert.equal(await evaluate(() =>
            [...document.querySelectorAll('[role="dialog"] button:disabled')].some(el => el.textContent.trim() === "Take quiz")), true)
        await dialogButton("Close")
        await startFromLibrary()
        assert.equal(starts.length, 0)
        assert.equal(await unloadIsBlocked(), false)
        rejectFirst = true
        await begin()
        await question("Choose two")
        assert.equal(await text("main h2", "Question review"), false)
        assert.equal(await hasTimer(), false)
        assert.equal(await unloadIsBlocked(), true)
        assert.equal(await text('[role="progressbar"]', "Question 1 of 3"), true)
        assert.deepEqual(await progress(), ["100%", "0%", "0%"])
        assert.equal(await text("main h1", "Test quiz"), false)
        assert.equal(await text("main p", "Test description"), false)
        assert.equal(await text("main header button", "Submit"), true)
        assert.equal(await text("main form button", "Submit"), false)
        assert.equal(await text("fieldset[data-active] legend button", "Clear answer"), true)
        assert.equal(await text("fieldset[data-active] span", "This is the answer description."), true)
        assert.deepEqual(await evaluate(() =>
            [...document.querySelectorAll("fieldset[data-active] input")].map(input => [input.type, input.value])),
        [["checkbox", "8"], ["checkbox", "3"], ["checkbox", "1"]])
        await choose(8)
        await choose(3)
        await main("Next")
        await question("Is this true?")
        assert.deepEqual(await progress(), ["100%", "100%", "0%"])
        const navigationPositions = await evaluate(() => ["Previous", "Next"].map(label => {
            const button = [...document.querySelectorAll("main form button")].find(el => !el.hidden && el.textContent.trim() === label)
            const { x, y } = button.getBoundingClientRect()
            return { x, y }
        }))
        assert.ok(navigationPositions[0].x < navigationPositions[1].x)
        assert.equal(navigationPositions[0].y, navigationPositions[1].y)
        await main("Next")
        await question("Choose one")
        assert.deepEqual(await progress(), ["100%", "100%", "100%"])
        assert.equal(await text("main form button:disabled", "Next"), true)
        assert.equal(await text("main form button", "Submit"), false)
        await choose(9)
        await choose(4)
        assert.deepEqual(await selection(), ["4"])
        assert.equal(await text("main form button", "Next"), false)
        assert.equal(await text("main header button", "Submit"), true)
        await click("main form button", "Submit")
        await dialog("Submit quiz?")
        assert.equal(await text('[data-slot="dialog-description"]', "1 question is unanswered."), true)
        await dialogButton("Cancel")
        assert.equal(submissions.length, 0)
        await main("Clear answer")
        assert.deepEqual(await selection(), [])
        assert.equal(await text("main form button:disabled", "Next"), true)
        assert.equal(await text("main form button", "Submit"), false)
        await main("Previous")
        await question("Is this true?")
        assert.equal(await evaluate(() => document.querySelector("fieldset[data-active] input").type), "radio")
        await choose(2)
        await main("Previous")
        await question("Choose two")
        assert.deepEqual(await progress(), ["100%", "0%", "0%"])
        assert.deepEqual(await selection(), ["8", "3"])
        await captureFormDesign(command, evaluate, "test-taking")
        await main("Submit")
        await dialog("Submit quiz?")
        assert.equal(await text('[data-slot="dialog-description"]', "1 question is unanswered."), true)
        await dialogButton("Cancel")
        assert.equal(submissions.length, 0)
        await main("Submit")
        await dialogButton("Submit quiz")
        await waitFor(() => text("main button", "Retry submission"), "uncertain submission")
        assert.deepEqual(submissions[0].body, { answers: [{ question_id: 22, option_ids: [8, 3] }, { question_id: 10, option_ids: [2] }] })
        await main("Retry submission")
        await completed()
        assert.deepEqual(submissions[1].body, submissions[0].body)
        assert.equal(submissions[1].attemptId, submissions[0].attemptId)
        assert.equal(await text("main dd", "2 / 3"), true)
        assert.equal(await evaluate(() => document.querySelector('[aria-label="Success rate"]').getAttribute("aria-valuenow")), "66.67")
        assert.equal(await text("main dd", "1:05"), true)
        await captureFormDesign(command, evaluate, "test-results")
        await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
        try {
            await main("Detail")
            await waitFor(() => evaluate(() => {
                const heading = document.activeElement?.querySelector("h2")
                const navbar = document.querySelector("header")
                return heading?.textContent === "Question review" && navbar.getBoundingClientRect().top >= 0 && window.scrollY === 0
            }), "result review receives focus without scrolling past the navbar")
        } finally {
            await command("Emulation.clearDeviceMetricsOverride")
        }
        assert.equal(await text("main h2", "Question review"), true)
        assert.equal(await text("main span", "Correct answer"), true)
        assert.equal(await text("main span", "Incorrect answer"), true)
        assert.equal(await evaluate(() => {
            const incorrect = [...document.querySelectorAll("main li li span")].find(el => el.textContent === "Incorrect answer")
            return !!incorrect?.closest("li")?.querySelector("svg.lucide-x")
        }), true)
        assert.equal(await evaluate(() => {
            const missing = [...document.querySelectorAll("main li li span")].find(el => el.textContent === "Missing answer")
            return missing?.closest("li")?.querySelector("span[aria-hidden]")?.textContent === "!"
        }), true)
        assert.equal(await text("main p", "Unanswered"), true)
        for (const theme of ["Light", "Dark"]) {
            await click("header button", "Toggle theme")
            await click("[role=menuitem]", theme)
            await waitFor(() => evaluate(theme => document.documentElement.classList.contains(theme.toLowerCase()), theme), `${theme} result review`)
            const colors = await evaluate(() => {
                const sample = document.createElement("span")
                document.body.append(sample)
                const reference = (marker, border, background) => {
                    Object.assign(sample.style, { color: marker, borderColor: border, backgroundColor: background })
                    const style = getComputedStyle(sample)
                    return [style.color, style.borderTopColor, style.backgroundColor]
                }
                const green = reference("var(--chart-3)", "color-mix(in oklab, var(--chart-3) 60%, transparent)",
                    "color-mix(in oklab, var(--chart-3) 10%, transparent)")
                const red = reference("var(--destructive)", "color-mix(in oklab, var(--destructive) 50%, transparent)",
                    "color-mix(in oklab, var(--destructive) 15%, transparent)")
                const yellow = reference(document.documentElement.classList.contains("dark") ? "var(--color-yellow-400)" : "var(--color-yellow-700)",
                    "color-mix(in oklab, var(--color-yellow-500) 50%, transparent)", "color-mix(in oklab, var(--color-yellow-500) 15%, transparent)")
                const neutral = reference("var(--foreground)", "var(--border)", "transparent")
                sample.remove()
                return [...document.querySelectorAll("main ol > li li")].map(row => {
                    const marker = getComputedStyle(row.querySelector("[aria-hidden]"))
                    const style = getComputedStyle(row)
                    const tone = [["green", green], ["red", red], ["yellow", yellow], ["default", neutral]].find(([, [color, border, background]]) =>
                        marker.color === color && style.borderTopColor === border && style.backgroundColor === background)?.[0]
                    return [row.querySelector("p").textContent, tone]
                })
            })
            assert.deepEqual(colors, [["Beta", "green"], ["Alpha", "red"], ["Gamma", "default"],
                ["False", "green"], ["True", "default"], ["Second", "yellow"], ["First", "default"]], `${theme} answer colors`)
        }
        await captureFormDesign(command, evaluate, "test-review")
        await main("Summary")
        await completed()
        const startsBeforeRetry = starts.length
        await main("Try again")
        await waitFor(() => text("main button", "Begin quiz"), "retry returns to the start screen")
        assert.equal(starts.length, startsBeforeRetry)
        await back()
        await waitFor(() => evaluate(() => location.pathname === "/library" && location.search === "?q=quiz"), "Library filters restored")

        duration = 1_800
        await startFromLibrary()
        await begin()
        await waitFor(hasTimer, "timed attempt")
        await evaluate(() => history.back())
        await dialog("Discard this quiz attempt?")
        await dialogButton("Cancel")
        await waitFor(() => at(testPath), "canceled browser Back")
        await main("Submit")
        await dialog("Submit quiz?")
        await waitFor(() => text("main button", "Retry submission"), "timer submits during manual confirmation")
        const automatic = submissions.at(-1)
        assert.equal(automatic.attemptId, starts.at(-1).attempt_id)
        assert.deepEqual(automatic.body, { answers: [] })
        assert.ok(automatic.receivedAt >= Date.parse(starts.at(-1).deadline) - 200)
        assert.ok(automatic.receivedAt < Date.parse(starts.at(-1).expires_at))
        assert.equal(submissions.filter(entry => entry.attemptId === automatic.attemptId).length, 1)
        assert.deepEqual(deletions, [])
        // A saved response can still be replayed after its temporary attempt expires.
        await sleep(Math.max(0, Date.parse(starts.at(-1).expires_at) - Date.now() + 50))
        await main("Retry submission")
        await completed()
        assert.deepEqual(submissions.at(-1).body, automatic.body)
        assert.equal(submissions.at(-1).attemptId, automatic.attemptId)
        assert.ok(submissions.at(-1).receivedAt >= Date.parse(starts.at(-1).expires_at))
        rejectFirst = false
        const beforeAbandon = submissions.length
        await back()
        await waitFor(() => at("/library"), "return from summary")

        holdDelete = true
        await startFromLibrary()
        await begin()
        await waitFor(hasTimer, "timed attempt to abandon")
        await back()
        await dialog("Discard this quiz attempt?")
        await dialogButton("Discard and leave")
        await waitFor(() => releaseDelete, "pending DELETE")
        assert.equal(await hasTimer(), false)
        await pastDeadline(starts.at(-1))
        assert.equal(deletions.at(-1), starts.at(-1).attempt_id)
        assert.equal(submissions.length, beforeAbandon)
        releaseDelete()
        releaseDelete = undefined
        await waitFor(() => at("/library"), "navigation after abandonment")

        await startFromLibrary()
        await begin()
        await waitFor(hasTimer, "timed attempt before logout")
        await evaluate(() => { window.confirm = () => true })
        await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
        await click('header button[aria-label="Account menu"]')
        await click("[role=menuitem]", "Logout")
        await waitFor(() => releaseDelete, "logout waits for deletion")
        assert.equal(loggedOut(), 0)
        assert.equal(await hasTimer(), false)
        await pastDeadline(starts.at(-1))
        assert.equal(submissions.length, beforeAbandon)
        releaseDelete(503)
        await waitFor(() => at("/login"), "logout after unconfirmed abandonment")
        assert.equal(loggedOut(), 1)
        assert.deepEqual(deletions, starts.slice(2).map(item => item.attempt_id))

        fixture.authStatus = 200
        duration = null
        for (const [status, code, detail] of [[409, "attempt_questions_changed", "The quiz's questions changed. Start a new attempt."],
            [410, "attempt_expired", "This quiz attempt has expired."]]) {
            submitError = { status, code, detail }
            await go(testPath)
            const prior = starts.length
            await waitFor(() => text("main button", "Begin quiz"), "direct visit needs Begin")
            assert.equal(starts.length, prior)
            await begin()
            await question("Choose two")
            await main("Submit")
            await dialogButton("Submit quiz")
            await waitFor(() => text("main [role=alert]", detail), "definitive submission failure")
            assert.equal(await unloadIsBlocked(), false)
        }
        await main("Start a new attempt")
        await question("Choose two")
        submitError = { status: 401, detail: "Session expired" }
        fixture.authStatus = 401
        await main("Submit")
        await dialogButton("Submit quiz")
        await waitFor(() => at("/login"), "session expiry leaves the active test")
        assert.equal(deletions.length, 2)
    })
})

test("Forms modal and history publish complete statistics and safely retry resets in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 80_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 401
    const formId = id(4001)
    const formPath = "/forms/" + formId
    const detailPath = formPath + "/responses"
    const historyPath = formPath + "/results"
    const form = {
        id: formId, title: "Exam", type: "form", tags: [], description: null, time_to_finish: null,
        questions: [], questions_version: 2, created_at: stamp, updated_at: stamp,
    }
    const result = (number, score, day) => ({
        id: id(number), form_id: formId, score, earned_points: 9, max_points: 10, finish_time: 125,
        created_at: `2026-01-0${day}T12:00:00Z`,
    })
    const recent = result(4103, 90, 3)
    const legacy = { ...result(4102, 60, 2), earned_points: null, max_points: null, finish_time: null }
    const earliest = result(4101, 30, 2)
    const afterConflict = result(4104, 80, 4)
    const afterReset = result(4105, 95, 5)
    const review = [{
        id: 8, title: "Which number is prime?", input_type: "single_choice", earned_points: 0, max_points: 1,
        selected_option_ids: [3], correct_options: [2],
        options: [{ id: 2, answer: "Seven", description: "Its only divisors are one and itself." },
            { id: 3, answer: "Nine", description: null }],
    }]
    let rows = [recent, legacy, earliest], revision = 4, holdCursor = true, failCursor = false, releaseCursor
    let resetMode = "conflict", releaseReset
    const requests = [], resets = []

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const send = (payload, status = 200) => {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(status === 204 ? undefined : JSON.stringify(payload))
        }
        if (route === "/library") return send({ items: [form], has_more: false, next_cursor: null })
        if (route === formPath) return send(form)
        if (route === detailPath && req.method === "GET") {
            const cursor = url.searchParams.get("cursor")
            requests.push({ cursor, revision })
            if (cursor && (failCursor || cursor !== `older-${revision}`)) return send({ detail: "Invalid cursor" }, 422)
            const page = cursor ? rows.slice(2) : rows.slice(0, 2)
            const hasMore = !cursor && rows.length > 2
            const response = { items: page, has_more: hasMore, next_cursor: hasMore ? `older-${revision}` : null, results_revision: revision }
            if (cursor && holdCursor) {
                releaseCursor = () => send(response)
                return
            }
            return send(response)
        }
        if (route === detailPath && req.method === "DELETE") {
            const expected = Number(url.searchParams.get("expected_results_revision"))
            resets.push(expected)
            if (resetMode === "conflict") {
                revision++
                rows = [afterConflict]
                return send({ detail: { message: "Form changed", results_revision: revision } }, 409)
            }
            if (resetMode === "interrupted" && expected === revision) {
                releaseReset = () => {
                    revision++
                    rows = []
                    send({ detail: "Cleanup could not be confirmed" }, 503)
                }
                return
            }
            if (resetMode === "interrupted" && expected === revision - 1) return send(null, 204)
            if (expected !== revision) return send({ detail: { message: "Form changed", results_revision: revision } }, 409)
            revision++
            rows = []
            return send(null, 204)
        }
        if (route.startsWith(detailPath + "/")) {
            const row = rows.find(row => row.id === route.slice(detailPath.length + 1))
            return row ? send({ ...row, questions: row.id === legacy.id ? null : review, answers: [] }) : send({ detail: "Result not found" }, 404)
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async ({ command, evaluate }, libraryUrl) => {
        const go = path => command("Page.navigate", { url: new URL(path, libraryUrl).href })
        const text = (selector, label) => evaluate((selector, label) =>
            [...document.querySelectorAll(selector)].some(el => el.textContent.trim() === label), selector, label)
        const see = (selector, label) => waitFor(() => text(selector, label), label)
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el =>
                (label == null || el.textContent.trim() === label) && !el.matches(":disabled") && el.getClientRects().length)
            if (!element) return false
            element.click()
            return true
        }, selector, label), `click ${label ?? selector}`)
        const modal = title => see('[data-slot="dialog-title"]', title)
        const dialog = '[data-slot="dialog-content"]'
        const dialogButton = label => click('[role="dialog"] button', label)
        const canReset = () => text(dialog + " button", "Reset results")
        const toggle = () => click(dialog + " " + itemViewSwitch)
        const modalScore = (label, score) => waitFor(() => evaluate((dialog, label, score) =>
            [...document.querySelectorAll(dialog + " dl dt")].some(term => term.textContent === label &&
                term.nextElementSibling?.textContent === score), dialog, label, score), label + " " + score)
        const confirmation = async () => {
            await dialogButton("Reset results")
            await modal("Reset results?")
            assert.equal(await text('[data-slot="dialog-description"]',
                "This permanently deletes all results for this quiz and invalidates unfinished attempts."), true)
        }

        await go(historyPath + "/" + recent.id)
        await waitFor(() => evaluate(() => location.pathname === "/login"), "guest result review redirects")
        fixture.authStatus = 200
        await go("/library?q=Exam")
        await click('button[aria-label="Open quiz Exam"]')
        await modal("Exam")
        await waitFor(() => releaseCursor, "second modal history page requested automatically")
        await see(dialog + " p", "Loading all attempts for statistics…")
        assert.equal(await text(dialog + " dt", "Average score"), false)
        assert.equal(await text(dialog + " dt", "Latest completed score"), false)
        assert.equal(await text(dialog + " p", "Not taken yet"), false)
        assert.equal(await canReset(), false)
        holdCursor = false
        releaseCursor()
        await modalScore("Average score", "60%")
        await modalScore("Latest completed score", "90%")
        holdCursor = true
        releaseCursor = undefined
        await dialogButton("View results")
        await see("main h2", "Attempt history")
        await waitFor(() => releaseCursor, "second history page requested automatically")
        await see("main td", "90%")
        assert.equal(await text("main h2", "Statistics"), false)
        holdCursor = false
        releaseCursor()
        await see("main h2", "Statistics")
        assert.deepEqual(await evaluate(() => [...document.querySelectorAll("main dl dd")].map(el => el.textContent)), ["3", "60%", "90%"])
        assert.equal(await text("main button", "Reset results"), false)
        await see("main figcaption", "Score progression")
        await waitFor(() => evaluate(() => document.querySelector(".recharts-line-curve")?.getTotalLength() > 0), "score progression is drawn")
        const chart = '[data-slot="chart"] svg.recharts-surface[role="application"]'
        const tooltip = '[data-slot="chart-tooltip"]'
        const point = await evaluate(() => {
            const dot = document.querySelector(".recharts-line-dot")
            dot.scrollIntoView({ block: "nearest" })
            const { x, y, width, height } = dot.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        })
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
        await see(`${tooltip} span`, "30%")

        await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 })
        await evaluate(selector => document.querySelector(selector).focus(), chart)
        const arrowRight = () => command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 })
        await waitFor(() => evaluate(selector => document.activeElement.matches(selector), chart), "chart receives keyboard focus")
        // The two oldest attempts share a date but must have separate keyboard positions.
        if (!(await text(`${tooltip} span`, "30%"))) await arrowRight()
        await see(`${tooltip} span`, "30%")
        await arrowRight()
        await see(`${tooltip} span`, "60%")

        await click("header button", "Toggle theme")
        await click("[role=menuitem]", "Light")
        await waitFor(() => evaluate(() => document.documentElement.classList.contains("light")), "history in light theme")
        const axisColor = () => evaluate(() => getComputedStyle(document.querySelector(".recharts-cartesian-axis-tick-value")).fill)
        const lightAxis = await axisColor()
        await click("header button", "Toggle theme")
        await click("[role=menuitem]", "Dark")
        await waitFor(() => evaluate(() => document.documentElement.classList.contains("dark")), "history in dark theme")
        assert.notEqual(await axisColor(), lightAxis)
        await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
        try {
            await waitFor(() => evaluate(selector => {
                const bounds = document.querySelector(selector)?.getBoundingClientRect()
                return bounds?.width > 0 && bounds.right <= innerWidth && document.querySelector("main > section").scrollWidth <= innerWidth
            }, chart), "chart fits narrow layout")
        } finally {
            await command("Emulation.clearDeviceMetricsOverride")
        }
        await captureFormDesign(command, evaluate, "score-progression")

        await click(`main a[href="${historyPath}/${recent.id}"]`)
        await click("main button", "Detail")
        await see("main h3", "Which number is prime?")
        await see("main span", "Correct answer")
        await see("main span", "Selected")
        await see("main span", "Incorrect answer")
        await click("main button", "Summary")
        await see("main dd", "2:05")
        await click("main a", "Try again")
        await see("main button", "Begin quiz")
        await click("main a", "Back")
        await waitFor(() => evaluate(path => location.pathname === path, historyPath + "/" + recent.id), "returns to the originating attempt")
        await click("main a", "Back")
        await click(`main a[href="${historyPath}/${legacy.id}"]`)
        await see("main p", "Question details are unavailable for this attempt.")
        await see("main dd", "Unavailable")
        await waitFor(() => evaluate(() => document.querySelector('[aria-label="Success rate"]')?.getAttribute("aria-valuenow") === "60"), "legacy score")

        failCursor = true
        await click("main a", "Back")
        await see("main button", "Reload history")
        assert.equal(await text("main h2", "Statistics"), false)
        assert.equal(await text("main button", "Reset results"), false)
        failCursor = false
        await click("main button", "Reload history")
        await see("main h2", "Statistics")

        await click("main a", "Back")
        await waitFor(() => evaluate(() => location.pathname === "/library" && location.search === "?q=Exam"), "Library filters restored")
        await click('button[aria-label="Open quiz Exam"]')
        await modal("Exam")
        await modalScore("Average score", "60%")
        await toggle()
        await confirmation()
        await click(resultResetButtons, "Cancel")
        assert.deepEqual(resets, [])
        await confirmation()
        await click(resultResetButtons, "Reset results")
        await see(dialog + " [role=status]", "The result history changed. Review the latest history before confirming another reset.")
        await toggle()
        await modalScore("Average score", "80%")
        assert.deepEqual(resets, [4])

        resetMode = "interrupted"
        await toggle()
        await confirmation()
        await click(resultResetButtons, "Reset results")
        await waitFor(() => releaseReset, "pending reset")
        await dialogButton("Close")
        await modal("Exam")
        assert.equal(await text(dialog + " button:not(:disabled)", "Reset results"), false)
        assert.equal(await text(dialog + " button:not(:disabled)", "Delete"), false)
        assert.equal(await evaluate(selector => document.querySelector(selector)?.getAttribute("aria-checked"),
            dialog + " " + itemViewSwitch), "false")
        releaseReset()
        await see(dialog + " button", "Retry same reset")
        assert.equal(await canReset(), false)
        assert.deepEqual(resets, [4, 5])
        rows = [afterReset]
        await dialogButton("Retry same reset")
        await see(dialog + " [role=status]", "Results reset.")
        await toggle()
        await modalScore("Latest completed score", "95%")
        assert.deepEqual(resets, [4, 5, 5])

        resetMode = "success"
        await toggle()
        await evaluate(dialog => {
            const field = document.querySelector(dialog + ' input[name="title"]')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Unsaved exam")
            field.dispatchEvent(new Event("input", { bubbles: true }))
            window.confirm = () => true
        }, dialog)
        await confirmation()
        await click(resultResetButtons, "Reset results")
        await see(dialog + " [role=status]", "Results reset.")
        assert.equal(await evaluate(dialog => document.querySelector(dialog + ' input[name="title"]').value, dialog), "Unsaved exam")
        await toggle()
        await see(dialog + " p", "Not taken yet")
        assert.equal(await canReset(), false)
        assert.deepEqual(resets, [4, 5, 5, 6])
        assert.equal(requests.some(entry => entry.revision === 7 && entry.cursor === null), true)
        await dialogButton("Close")
        await go(historyPath + "/" + recent.id)
        await see("main [role=alert]", "This result is unavailable. It may have been removed.")
        await click("main a", "Back")
        await see("main p", "No completed attempts yet.")
        await click("main a", "Back")
        await waitFor(() => evaluate(() => location.pathname === "/library" && !location.search), "direct visit falls back within StudyDesk")
    })
})

test("Forms Library and metadata modals reconcile writes in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 65_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const note = { id: id(1000), type: "note", title: "Alice note", content: "Note details", tags: [], created_at: stamp, updated_at: stamp }
    const file = {
        id: id(1001), type: "file", title: "Alice file", filename: "fixture.pdf", mime_type: "application/pdf",
        size: 12, tags: [], created_at: stamp, updated_at: stamp,
    }
    const formId = id(1004)
    const formPath = "/forms/" + formId
    const createPayloads = []
    const patches = []
    const linkPayloads = []
    let form, linked = false, failLinkRead = false, uncertainCreate = false, failPatch = false, failFormRead = false

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const method = req.method
        const send = (payload, status = 200) => {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(JSON.stringify(payload))
        }
        const readBody = handler => {
            let body = ""
            req.on("data", chunk => { body += chunk })
            req.on("end", () => handler(JSON.parse(body)))
        }
        if (route === "/library") {
            return send({ items: [note, file, ...(form ? [form] : [])], has_more: false, next_cursor: null })
        }
        if (route === "/forms/" && method === "POST") {
            return readBody(body => {
                createPayloads.push(body)
                if (uncertainCreate) return send({ detail: "Unknown outcome" }, 503)
                form = { id: formId, type: "form", ...body, questions: [], questions_version: 1, created_at: stamp, updated_at: stamp }
                return send({ inserted_id: formId }, 201)
            })
        }
        if (route === formPath) {
            if (!form) return send({ detail: "Missing form" }, 404)
            if (method === "PATCH") return readBody(body => {
                patches.push(body)
                if (failPatch) {
                    failFormRead = true
                    return send({ detail: "Unknown metadata write" }, 503)
                }
                form = { ...form, ...body }
                return send(form)
            })
            if (method === "DELETE") {
                form = undefined
                linked = false
                // Simulate a committed deletion followed by a response the client cannot trust.
                return send({ detail: "Unknown deletion outcome" }, 503)
            }
            return failFormRead ? send({ detail: "Unavailable metadata" }, 503) : send(form)
        }
        if (route === formPath + "/responses") {
            return send({ items: [], has_more: false, next_cursor: null, results_revision: 1 })
        }
        if (route === "/links/items") return send([{ id: note.id, type: note.type, title: note.title }])
        if (route === "/links/" && method === "POST") return readBody(body => {
            linkPayloads.push(body)
            if (linkPayloads.length === 1) return send({ detail: "Unknown link outcome" }, 503)
            linked = true
            return send({}, 201)
        })
        if (route === "/links/form/" + formId) {
            if (failLinkRead) return send({ detail: "Unavailable links" }, 503)
            return send(linked ? [{ item_type: "note", item_id: note.id, title: note.title, link_id: id(2000) }] : [])
        }
        if (route === "/links/note/" + note.id) {
            return send(linked ? [{ item_type: "form", item_id: formId, title: form.title, link_id: id(2000) }] : [])
        }
        if (route === "/notes/" + note.id && method === "GET") return send(note)
        if (route === "/files/" + file.id) return send(file)
        if (route === "/files/" + file.id + "/preview") {
            res.writeHead(206, { "Content-Type": "application/pdf", "Content-Range": "bytes 0-0/12" })
            return res.end("%")
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async ({ evaluate, command }, libraryUrl) => {
        const dialog = '[data-slot="dialog-content"]'
        const clickText = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el => el.textContent.trim() === label)
            if (!element || element.disabled || element.getAttribute("aria-disabled") === "true") return false
            element.click()
            return true
        }, selector, label), `click ${label}`)
        const fill = (selector, value) => waitFor(() => evaluate((selector, value) => {
            const element = document.querySelector(selector)
            if (!element || element.disabled) return false
            const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(proto, "value").set.call(element, value)
            element.dispatchEvent(new Event("input", { bubbles: true }))
            return true
        }, selector, value), selector)
        const waitForTitle = label => waitFor(() => evaluate((dialog, label) =>
            document.querySelector(`${dialog} [data-slot="dialog-title"]`)?.textContent === label, dialog, label), label)
        const closed = () => waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "modal closed")
        const toggle = () => clickText(`${dialog} ${itemViewSwitch}`, "")
        const openCreate = async () => {
            await clickText('button[aria-label="Add item"]', "")
            await clickText("[role=menuitem]", "Quiz")
            await waitForTitle("Create Quiz")
        }

        await command("Page.navigate", { url: libraryUrl })
        await openCreate()
        await fill(`${dialog} input[name=title]`, "Study quiz")
        await fill(`${dialog} textarea[name=description]`, "For review")
        await fill(`${dialog} input[name=minutes]`, "1")
        await fill(`${dialog} input[name=seconds]`, "15")
        await fill(`${dialog} [placeholder="Search items to link..."]`, "Alice")
        await clickText(`${dialog} [role=option] span.truncate`, note.title)
        await fill(`${dialog} [aria-label="Search tags"]`, "Late tag")
        await clickText(`${dialog} [role=option]`, "Late tag")
        await clickText(`${dialog} button`, "Create")

        await openedInView(evaluate, dialog, "Study quiz")
        await waitFor(() => evaluate(dialog => [...document.querySelectorAll(`${dialog} p`)]
            .some(paragraph => paragraph.textContent === "Not taken yet"), dialog), "no completed attempts")
        assert.deepEqual(await evaluate(dialog => {
            const modal = document.querySelector(dialog)
            return {
                description: [...modal.querySelectorAll("p")].some(paragraph => paragraph.textContent === "For review"),
                fields: !!modal.querySelector('input[name="title"], textarea, [role=combobox]'),
                labels: [...modal.querySelectorAll('[data-slot=dialog-footer] button')].map(button => button.textContent.trim()),
                values: [...modal.querySelectorAll("dl dd")].map(value => value.textContent),
            }
        }, dialog), { description: true, fields: false, labels: ["Edit questions", "View results", "Take quiz"], values: ["0", "1:15"] })
        await toggle()
        await waitFor(() => evaluate(dialog => !!document.querySelector(`${dialog} [aria-label="Remove Alice note"]:not(:disabled)`), dialog),
            "link draft in the created form editor")
        assert.deepEqual(createPayloads, [{ title: "Study quiz", description: "For review", tags: [id(33)], time_to_finish: 75 }])
        await assertButtonRadius(evaluate, dialog)
        await command("Emulation.setDeviceMetricsOverride", { width: 360, height: 585, deviceScaleFactor: 1, mobile: false })
        try {
            await evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
            const footer = await evaluate(dialog => {
                const modal = document.querySelector(dialog)
                const scroll = modal.querySelector(".overflow-y-auto.flex-1")
                const buttons = [...modal.querySelectorAll('[data-slot="dialog-footer"] button')]
                const before = buttons.map(button => button.getBoundingClientRect().top)
                scroll.scrollTop = scroll.scrollHeight
                return {
                    labels: buttons.map(button => button.textContent.trim()),
                    offscreen: buttons.flatMap((button, index) => {
                        const { left, right, bottom, top } = button.getBoundingClientRect()
                        return Math.abs(top - before[index]) <= 1 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight
                            ? [] : [{ label: button.textContent, left, right, bottom, top, before: before[index], viewport: [innerWidth, innerHeight] }]
                    }),
                    scrolled: scroll.scrollTop > 0,
                }
            }, dialog)
            assert.deepEqual(footer.labels, ["Save changes", "Edit questions", "View results", "Take quiz", "Delete"])
            assert.deepEqual(footer.offscreen, [])
            assert.equal(footer.scrolled, true)
        } finally {
            await command("Emulation.clearDeviceMetricsOverride")
        }
        await evaluate(dialog => { document.querySelector(`${dialog} .overflow-y-auto.flex-1`).scrollTop = 0 }, dialog)
        await captureFormDesign(command, evaluate, "form-modal")
        assert.deepEqual(await evaluate(dialog => [...document.querySelectorAll(`${dialog} button:disabled`)]
            .map(el => el.textContent.trim()).filter(label => ["Edit questions", "Take quiz", "View results"].includes(label)), dialog),
        ["Take quiz"])
        await clickText(`${dialog} button`, "Save changes")
        await closed()
        assert.equal(createPayloads.length, 1)
        assert.deepEqual(patches, [])
        assert.deepEqual(linkPayloads, Array(2).fill({ item_a_type: "form", item_a_id: formId, item_b_type: "note", item_b_id: note.id }))

        await clickText('button[aria-label="Open quiz Study quiz"]', "Study quiz")
        await openedInView(evaluate, dialog, "Study quiz")
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} [data-slot="dialog-header"]`)
            ?.textContent.includes("Late tag"), dialog), "saved Form tag in the header")
        await clickText(`${dialog} [data-slot="dialog-header"] button`, note.title)
        await openedInView(evaluate, dialog, note.title)
        failLinkRead = true
        await clickText(`${dialog} button`, "Study quiz")
        await openedInView(evaluate, dialog, "Study quiz")
        await waitFor(() => evaluate(dialog => [...document.querySelectorAll(`${dialog} button`)]
            .some(el => el.textContent === "Retry links"), dialog), "link read retry")
        await toggle()
        await fill(`${dialog} textarea[name=description]`, "")
        await fill(`${dialog} input[name=minutes]`, "")
        await fill(`${dialog} input[name=seconds]`, "")
        await clickText(`${dialog} button`, "Save changes")
        await closed()
        assert.deepEqual(patches, [{ description: null, time_to_finish: null }])
        failLinkRead = false

        await clickText('button[aria-label="Open quiz Study quiz"]', "Study quiz")
        await waitForTitle("Study quiz")
        await toggle()
        await fill(`${dialog} input[name=title]`, "Unsaved quiz")
        await evaluate(() => { window.confirm = () => false })
        await clickText(`${dialog} button`, "Close")
        await toggle()
        assert.equal(await evaluate(dialog => document.querySelector(`${dialog} input[name=title]`).value, dialog), "Unsaved quiz")
        await evaluate(() => { window.confirm = () => true })
        await toggle()
        await toggle()
        assert.equal(await evaluate(dialog => document.querySelector(`${dialog} input[name=title]`).value, dialog), "Study quiz")
        await fill(`${dialog} input[name=title]`, "Discard on close")
        await clickText(`${dialog} button`, "Close")
        await closed()
        await clickText('button[aria-label="Open quiz Study quiz"]', "Study quiz")
        await openedInView(evaluate, dialog, "Study quiz")
        await toggle()
        assert.equal(await evaluate(dialog => document.querySelector(`${dialog} input[name=title]`).value, dialog), "Study quiz")
        await fill(`${dialog} input[name=title]`, "Revised quiz")
        failPatch = true
        await clickText(`${dialog} button`, "Save changes")
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} button[type=submit]`)?.disabled &&
            [...document.querySelectorAll(`${dialog} button`)].some(el => el.textContent === "Reload quiz"), dialog), "blocked uncertain edit")
        assert.equal(await evaluate(dialog => document.querySelector(`${dialog} input[name=title]`).value, dialog), "Revised quiz")
        failPatch = false
        failFormRead = false
        await clickText(`${dialog} button`, "Reload quiz")
        await clickText(`${dialog} button`, "Save changes")
        await closed()
        assert.deepEqual(patches.slice(1), [{ title: "Revised quiz" }, { title: "Revised quiz" }])

        await clickText("button", file.title)
        await waitForTitle(file.title)
        await assertButtonRadius(evaluate, dialog)
        await clickText(`${dialog} button`, "Close")
        await closed()

        await clickText('button[aria-label="Open quiz Revised quiz"]', "Revised quiz")
        await waitForTitle("Revised quiz")
        await toggle()
        await evaluate(() => {
            window.confirm = message => {
                window.formConfirmation = message
                return true
            }
        })
        await clickText(`${dialog} button`, "Delete")
        await closed()
        assert.match(await evaluate(() => window.formConfirmation), /links, attempts, and results/)
        await waitFor(() => evaluate(() => !document.querySelector('[aria-label="Open quiz Revised quiz"]')), "removed Library row")

        uncertainCreate = true
        await openCreate()
        await fill(`${dialog} input[name=title]`, "Unknown result")
        await clickText(`${dialog} button`, "Create")
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} button[type=submit]`)?.disabled &&
            document.querySelector(`${dialog} [role=alert]`)?.textContent.includes("Check the Library"), dialog), "uncertain create recovery")
        assert.equal(createPayloads.length, 2)
        await clickText(`${dialog} button`, "Back to Library")
        await closed()
    })
})

test("Note and File update modals view saved items and confirm discarded changes in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 120_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64")
    const image = {
        id: id(1100), type: "file", title: "Image fixture", filename: "long".repeat(26) + ".png",
        mime_type: "image/png", size: png.length, tags: [fixture.tags[0].id], created_at: stamp, updated_at: stamp,
    }
    // Serve a valid one-page PDF so Chromium keeps the preview open in its native viewer.
    let pdfContent = "%PDF-1.4\n"
    const pdfObjects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>",
    ]
    const offsets = pdfObjects.map((body, index) => {
        const offset = pdfContent.length
        pdfContent += `${index + 1} 0 obj\n${body}\nendobj\n`
        return String(offset).padStart(10, "0") + " 00000 n \n"
    })
    pdfContent += `xref\n0 4\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${pdfContent.length}\n%%EOF\n`
    const pdf = { ...image, id: id(1101), title: "PDF fixture", filename: "fixture.pdf", mime_type: "application/pdf", size: pdfContent.length, tags: [] }
    const noteTag = fixture.tags[2]
    const note = { id: id(1102), type: "note", title: "Linked reference", content: "__Saved note__\n\n+ Existing item",
        tags: [noteTag.id], created_at: stamp, updated_at: stamp }
    const pathFor = item => "/" + (item.type === "file" ? "files" : "notes") + "/" + item.id
    const linksFor = item => "/links/" + item.type + "/" + item.id
    const badge = (item, linkId) => ({ item_type: item.type, item_id: item.id, title: item.title, link_id: linkId })
    const linkId = id(1200)
    const patches = []
    let imageLinkReads = 0
    let imagePreviews = 0
    let pdfDownloads = 0
    let linkDeletes = 0
    let linked = true
    let deleted = false
    let releaseFirstLinks
    fixture.libraryResponse = send => send({ items: [image, note, ...(deleted ? [] : [pdf])], has_more: false })

    function middleware(req, res, next) {
        const route = new URL(req.url, "http://fixture").pathname.replace(/^\/fixture-api/, "")
        function send(payload, status = 200) {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(JSON.stringify(payload))
        }
        if (route === pathFor(image) + "/preview") {
            imagePreviews++
            res.writeHead(200, { "Content-Type": image.mime_type })
            return res.end(png)
        }
        if (route === pathFor(pdf) + "/preview") {
            if (req.headers.range === "bytes=0-0") {
                res.writeHead(206, { "Content-Type": pdf.mime_type, "Content-Range": `bytes 0-0/${pdf.size}` })
                return res.end(pdfContent[0])
            }
            res.writeHead(200, {
                "Content-Type": pdf.mime_type,
                "Content-Length": pdf.size,
                "Content-Disposition": 'inline; filename="fixture.pdf"',
                "Content-Security-Policy": "frame-ancestors 'none'",
                "X-Frame-Options": "DENY",
            })
            return res.end(pdfContent)
        }
        if (route === pathFor(pdf) + "/download") {
            pdfDownloads++
            res.writeHead(200, { "Content-Type": pdf.mime_type })
            return res.end("%PDF-fixture")
        }
        if (route === linksFor(image)) {
            imageLinkReads++
            if (imageLinkReads === 1) {
                releaseFirstLinks = () => send({ detail: "Temporary link read error" }, 503)
                return
            }
            return send(linked ? [badge(note, linkId)] : [])
        }
        if (route === linksFor(note)) return send(linked ? [badge(image, linkId)] : [])
        if (route === "/links/" + linkId && req.method === "DELETE") {
            linkDeletes++
            if (linkDeletes === 2) linked = false
            return send({ detail: "Uncertain link deletion" }, 503)
        }
        const item = [image, pdf, note].find(item => route === pathFor(item))
        if (item) {
            if (req.method === "DELETE" && item === pdf) {
                deleted = true
                res.writeHead(204)
                return res.end()
            }
            if (req.method !== "PATCH") return send(item)
            let body = ""
            req.on("data", chunk => { body += chunk })
            req.on("end", () => {
                const patch = JSON.parse(body)
                patches.push(patch)
                send(Object.assign(item, patch))
            })
            return
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const dialog = ui.dialog
        const buttons = dialog + " button"
        const titleInput = dialog + ' input[name="title"]'
        const modeSwitch = dialog + " [role=switch]"
        const toggle = () => waitFor(() => evaluate(selector => {
            const control = document.querySelector(selector)
            if (!control || control.matches(":disabled, [data-disabled], [aria-disabled=true]")) return false
            control.click()
            return true
        }, modeSwitch), "switch item mode")
        const opened = title => waitFor(() => evaluate((dialog, title) =>
            document.querySelector(dialog + ' [data-slot="dialog-title"]')?.textContent === title, dialog, title), title)
        const view = checked => waitFor(() => evaluate((selector, checked) =>
            document.querySelector(selector)?.getAttribute("aria-checked") === String(checked), modeSwitch, checked), "item mode " + checked)
        const closed = () => waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "closed item modal")
        const titleValue = value => waitFor(() => evaluate((selector, value) =>
            document.querySelector(selector)?.value === value, titleInput, value), value)
        const fill = (selector, value) => waitFor(() => evaluate((selector, value) => {
            const field = document.querySelector(selector)
            if (!field) return false
            const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(proto, "value").set.call(field, value)
            field.dispatchEvent(new Event("input", { bubbles: true }))
            return true
        }, selector, value), selector)
        const assertReadOnly = () => evaluate(dialog => {
            const modal = document.querySelector(dialog)
            return !!modal && !modal.querySelector('input[name="title"], textarea, [role=combobox], [data-slot=dialog-footer]') &&
                ![...modal.querySelectorAll("button")].some(button => ["Delete", "Cancel", "Save changes"].includes(button.textContent.trim()))
        }, dialog)

        await ui.viewport(320, 570)
        await command("Page.navigate", { url: libraryUrl })
        await ui.click(image.title, "button")
        await opened(image.title)
        await view(true)
        assert.ok(await assertReadOnly())
        await ui.text("Loading links…")
        await waitFor(() => releaseFirstLinks, "held initial links")
        releaseFirstLinks()
        await ui.click("Retry links", buttons)
        await waitFor(() => evaluate((dialog, note) =>
            [...document.querySelectorAll(dialog + " [data-slot=dialog-header] button")]
                .some(button => button.textContent.trim() === note), dialog, note.title), "header link populated before editing")
        await waitFor(() => evaluate(dialog => document.querySelector(dialog + " img")?.naturalWidth > 0, dialog), "loaded image thumbnail")
        for (const value of ["Original filename", image.filename, "Uploaded", "PNG", image.size + " B", fixture.tags[0].name]) {
            await ui.text(value)
        }
        assert.equal(await evaluate(dialog => document.querySelector(dialog + " time")?.dateTime, dialog), stamp)
        assert.ok(await evaluate(dialog => {
            const modal = document.querySelector(dialog)
            const bounds = modal.getBoundingClientRect()
            return bounds.left >= 0 && bounds.right <= innerWidth &&
                [...modal.querySelectorAll("dl, [aria-label='File preview'], [data-slot=dialog-footer]")]
                    .every(element => element.scrollWidth <= element.clientWidth + 1)
        }, dialog))

        await ui.click("Open preview", buttons)
        await waitFor(() => evaluate(() => !!document.querySelector('[aria-label="Image preview"]')), "fullscreen image preview")
        const previewButtons = '[role="dialog"]:has([aria-label="Image preview"]) button'
        assert.ok(await buttonSurfacesAreOpaque(evaluate, previewButtons))
        const zoom = await evaluate(() => {
            const button = document.querySelector('[aria-label="Zoom in"]')
            const { x, y, width, height } = button.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
        })
        await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...zoom })
        await waitFor(() => evaluate(() => document.querySelector('[aria-label="Zoom in"]').matches(":hover")), "hover zoom control")
        assert.ok(await buttonSurfacesAreOpaque(evaluate, previewButtons))
        await ui.click("Close preview", buttons)
        await evaluate(selector => document.querySelector(selector).focus(), modeSwitch)
        await ui.key(" ", 32)
        await view(false)
        await titleValue(image.title)
        assert.deepEqual(await evaluate(dialog => [...document.querySelectorAll(dialog + ' [data-slot=dialog-footer] button')]
            .map(button => button.textContent.trim()), dialog), ["Save changes", "Delete"])
        await evaluate(() => {
            window.confirmations = []
            window.confirm = message => {
                window.confirmations.push(message)
                return Boolean(window.allowDiscard)
            }
        })
        await toggle()
        await view(true)
        assert.deepEqual(await evaluate(() => window.confirmations), [])
        await toggle()
        await fill(titleInput, "Unsaved image title")
        await toggle()
        await titleValue("Unsaved image title")
        await view(false)
        assert.deepEqual(await evaluate(() => window.confirmations), ["Discard unsaved changes to this file?"])
        await ui.click("Close", buttons)
        await titleValue("Unsaved image title")
        assert.deepEqual(await evaluate(() => window.confirmations), Array(2).fill("Discard unsaved changes to this file?"))
        await evaluate(() => { window.allowDiscard = true })
        await toggle()
        await view(true)
        assert.ok(await assertReadOnly())
        assert.equal(imagePreviews, 1)

        await toggle()
        await titleValue(image.title)
        await fill(titleInput, "Saved image title")
        await ui.click("Remove " + note.title, buttons)
        await ui.click("Save changes", buttons)
        await ui.text("File details saved, but some links may not have been saved")
        await view(false)
        await toggle()
        await view(true)
        await opened(image.title)
        assert.equal(linkDeletes, 1)
        assert.deepEqual(patches, [{ title: "Saved image title" }])
        assert.equal(imagePreviews, 1)

        // After discarding the failed unlink, the saved link is clickable again.
        await ui.click(note.title, buttons)
        await opened(note.title)
        await view(true)
        assert.ok(await assertReadOnly())
        await waitFor(() => evaluate((dialog, tag) => document.querySelector(`${dialog} [data-slot="dialog-header"]`)
            ?.textContent.includes(tag), dialog, noteTag.name), "saved Note tag in the header")
        await waitFor(() => evaluate(dialog => document.querySelector(dialog + " strong")?.textContent === "Saved note", dialog), "saved Markdown viewer")
        await toggle()
        await titleValue(note.title)
        assert.deepEqual(await evaluate(dialog => [...document.querySelectorAll(dialog + ' [data-slot=dialog-footer] button')]
            .map(button => button.textContent.trim()), dialog), ["Save changes", "Delete"])
        await evaluate(() => {
            window.confirmations = []
            window.allowDiscard = false
        })
        const editor = '#edit-note-content .mdxeditor-rich-text-editor [contenteditable="true"]'
        await waitFor(() => evaluate(editor => !!document.querySelector(editor)?.querySelector("strong"), editor), "formatted note editor")
        await ui.click("Source mode", buttons)
        await waitFor(() => evaluate(() => !!document.querySelector(".mdxeditor-source-editor .cm-content")), "Markdown source editor")
        await ui.click("Rich text", buttons)
        await toggle()
        await view(true)
        assert.deepEqual(await evaluate(() => window.confirmations), [])
        await toggle()
        await fill(titleInput, "Unsaved note title")
        await toggle()
        await ui.click("Close", buttons)
        await titleValue("Unsaved note title")
        assert.deepEqual(await evaluate(() => window.confirmations), Array(2).fill("Discard unsaved changes to this note?"))
        await evaluate(() => { window.allowDiscard = true })
        await toggle()
        await view(true)
        await toggle()
        await titleValue(note.title)
        await fill(titleInput, "Saved note title")
        await ui.click("Remove " + image.title, buttons)
        await ui.click("Save changes", buttons)
        await ui.text("Note text saved, but links could not be fully saved")
        await toggle()
        await view(true)
        await opened(note.title)
        await toggle()
        await titleValue(note.title)
        assert.equal(await evaluate((dialog, title) => !!document.querySelector(dialog + ' [aria-label="Remove ' + title + '"]'), dialog, image.title), false)
        assert.equal(patches.find(patch => Object.hasOwn(patch, "content"))?.content, "__Saved note__\n\n+ Existing item")
        await ui.click("Source mode", buttons)
        await waitFor(() => evaluate(() => {
            const content = document.querySelector(".mdxeditor-source-editor .cm-content")
            if (!content) return false
            content.focus()
            return true
        }), "focus Markdown source editor")
        await command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 })
        await command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 })
        await command("Input.insertText", { text: "**Updated note**" })
        await ui.click("Rich text", buttons)
        await waitFor(() => evaluate(editor => document.querySelector(editor + " strong")?.textContent === "Updated note", editor), "source imported into rich text")
        await ui.click("Save changes", buttons)
        await closed()
        await ui.click(note.title, "button")
        await opened(note.title)
        await view(true)
        await waitFor(() => evaluate(dialog => document.querySelector(dialog + " strong")?.textContent === "Updated note", dialog), "updated Markdown viewer")
        await toggle()
        await fill(titleInput, "Discarded note title")
        await ui.click("Close", buttons)
        await closed()
        assert.equal(await evaluate(() => window.confirmations.at(-1)), "Discard unsaved changes to this note?")

        await ui.click(pdf.title, "button")
        await opened(pdf.title)
        await view(true)
        const previewLink = dialog + ' a[target="_blank"]'
        const previewPath = "/fixture-api" + pathFor(pdf) + "/preview"
        const previewUrl = new URL(previewPath, libraryUrl).href
        await waitFor(() => evaluate((selector, expected) => {
            const link = document.querySelector(selector)
            return link?.getAttribute("href") === expected && link.textContent.trim() === "Open preview"
        }, previewLink, previewPath), "PDF preview link")
        assert.ok(await evaluate(selector => {
            const link = document.querySelector(selector)
            return !link.hasAttribute("role") && link.relList.contains("noopener") && link.relList.contains("noreferrer")
        }, previewLink))

        async function verifyPreviewTab(activation) {
            const tab = await waitFor(async () => (await command("Target.getTargets")).targetInfos.find(target =>
                target.type === "page" && target.url === previewUrl), `PDF tab after ${activation}`)
            await command("Target.closeTarget", { targetId: tab.targetId })
            await waitFor(async () => (await command("Target.getTargets")).targetInfos.every(target =>
                target.targetId !== tab.targetId), "closed PDF preview tab")
            assert.equal(await evaluate(() => location.href), libraryUrl)
            await openedInView(evaluate, dialog, pdf.title)
        }

        // Trusted browser input exercises native new-tab navigation with default pop-up settings.
        const point = await evaluate(selector => {
            const link = document.querySelector(selector)
            link.scrollIntoView({ block: "center" })
            const rect = link.getBoundingClientRect()
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        }, previewLink)
        await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 })
        await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 })
        await verifyPreviewTab("click")
        assert.ok(await evaluate(selector => {
            const link = document.querySelector(selector)
            link.focus()
            return document.activeElement === link
        }, previewLink))
        await ui.key("Enter", 13)
        await verifyPreviewTab("Enter")
        await evaluate(() => {
            document.addEventListener("click", event => {
                if (!event.target.download) return
                event.preventDefault()
                window.downloadedFilename = event.target.download
            }, true)
        })
        await ui.click("Download", buttons)
        await waitFor(() => evaluate(() => window.downloadedFilename === "fixture.pdf"), "original PDF download filename")
        assert.equal(pdfDownloads, 1)
        await toggle()
        await view(false)
        await fill(titleInput, "Discarded PDF title")
        await ui.click("Close", buttons)
        await closed()
        assert.equal(await evaluate(() => window.confirmations.at(-1)), "Discard unsaved changes to this file?")
        await ui.click(pdf.title, "button")
        await openedInView(evaluate, dialog, pdf.title)
        await toggle()
        await ui.click("Delete", buttons)
        await closed()
        assert.equal(deleted, true)
    })
})

test("Events can be filtered, linked, and bulk deleted from the Library in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 65_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const sharedId = id(1000)
    const series = { id: sharedId, type: "event", title: "Study series", tags: [id(33)], created_at: stamp, updated_at: stamp }
    const note = { id: sharedId, type: "note", title: "Linked note", tags: [], content: "Note details", created_at: stamp, updated_at: stamp }
    const otherNote = { ...note, id: id(1001), title: "Selected note" }
    let rows = [series, note, otherNote]
    let linked = false
    const libraryReads = []
    const linkWrites = []
    const bulkDeletes = []

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const send = (payload, status = 200) => {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(JSON.stringify(payload))
        }
        const readBody = async handler => {
            let body = ""
            for await (const chunk of req) body += chunk
            handler(JSON.parse(body))
        }

        if (route === "/library") {
            const collections = url.searchParams.getAll("collections")
            libraryReads.push(collections)
            const items = rows.filter(row => !collections.length || collections.includes(`${row.type}s`))
            return send({ items, has_more: false, next_cursor: null })
        }
        if (route === `/notes/${sharedId}`) return send(note)
        if (route === `/events/${sharedId}`) return send({
            ...series, description: null, start_time: "2026-01-02T10:00:00Z", duration_minutes: 60,
            timezone: "UTC", repetition: null, exceptions: [], reminders: [],
        })
        if (route === `/links/event/${sharedId}`) {
            return send(linked ? [{ item_type: "note", item_id: sharedId, title: note.title, link_id: id(2000) }] : [])
        }
        if (route === "/links/items") return send(linked ? [] : [series])
        if (route === `/links/note/${sharedId}`) {
            return send(linked ? [{ item_type: "event", item_id: sharedId, title: series.title, link_id: id(2000) }] : [])
        }
        if (route === "/links/" && req.method === "POST") {
            return void readBody(body => {
                linkWrites.push(body)
                linked = true
                send({ id: id(2000) }, 201)
            })
        }
        if (route === "/bulk/delete" && req.method === "POST") {
            return void readBody(({ items }) => {
                bulkDeletes.push(items)
                rows = rows.filter(row => !items.some(item => item.type === row.type && item.id === row.id))
                if (!rows.includes(series)) linked = false
                send({ deleted: items.length, skipped: 0 })
            })
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async ({ evaluate, command }, libraryUrl) => {
        const dialog = '[data-slot="dialog-content"]'
        const eventCheckbox = '[aria-label="Select Event Study series"]'
        const noteCheckbox = '[aria-label="Select Note Linked note"]'
        const otherCheckbox = '[aria-label="Select Note Selected note"]'
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const elements = [...document.querySelectorAll(selector)]
            const element = label === null ? elements[0] : elements.find(el => el.textContent.trim() === label)
            if (!element || element.disabled || element.getAttribute("aria-disabled") === "true") return false
            element.click()
            return true
        }, selector, label ?? null), label ?? selector)
        const escape = () => command("Input.dispatchKeyEvent", {
            type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27,
        })
        const ensureTypesOpen = () => waitFor(() => evaluate(() => {
            const button = [...document.querySelectorAll("button")].find(el => el.textContent.trim().startsWith("Types"))
            if (!button) return false
            if (button.getAttribute("aria-expanded") !== "true") button.click()
            return true
        }), "open Types menu")

        await command("Page.navigate", { url: libraryUrl })
        await waitFor(() => evaluate(selector => {
            const title = [...document.querySelectorAll("span.truncate")].find(el => el.textContent === "Study series")
            const row = document.querySelector(selector)?.closest(".grid")
            return !!title?.closest("button") && row?.textContent.includes("Late tag") && !!row.querySelector("svg")
        }, eventCheckbox), "Event title, icon, and tag in the Library")
        await click('button[aria-label="Add item"]')
        await click('[role="menuitem"]', "Event")
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} [data-slot="dialog-title"]`)?.textContent === "Create Event", dialog), "Event creation modal")
        await click(`${dialog} button`, "Cancel")

        await ensureTypesOpen()
        await click('[role="menuitemcheckbox"]', "Event")
        await waitFor(() => evaluate((eventCheckbox, noteCheckbox) =>
            new URLSearchParams(location.search).get("collections") === "events" &&
            !!document.querySelector(eventCheckbox) && !document.querySelector(noteCheckbox),
        eventCheckbox, noteCheckbox), "Event type filter")
        assert.ok(libraryReads.some(collections => collections.join() === "events"))
        await ensureTypesOpen()
        await click('[role="menuitemcheckbox"]', "All")
        await escape()

        await click("button", "Linked note")
        await click(`${dialog} [data-slot="switch"]`)
        await waitFor(() => evaluate(dialog => {
            const input = document.querySelector(`${dialog} [placeholder="Search items to link..."]`)
            if (!input) return false
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Study")
            input.dispatchEvent(new Event("input", { bubbles: true }))
            return true
        }, dialog), "Event link search")
        await click(`${dialog} [role="option"] span.truncate`, "Study series")
        await waitFor(() => evaluate(dialog => {
            const badge = [...document.querySelectorAll(`${dialog} [data-slot="dialog-header"] [data-slot="badge"]`)]
                .find(el => el.textContent.trim() === "Study series")
            return !!badge?.closest("button")
        }, dialog), "a linked Event badge that can open the editor")
        await click(`${dialog} button`, "Save changes")
        await waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "note editor closed after saving")
        assert.deepEqual(linkWrites, [{ item_a_type: "note", item_a_id: sharedId, item_b_type: "event", item_b_id: sharedId }])
        await click("button", "Linked note")
        await click(`${dialog} [data-slot="dialog-header"] button`, "Study series")
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} [data-slot="dialog-title"]`)?.textContent === "Study series", dialog), "Event opened from its linked badge")
        assert.equal(await evaluate(selector => document.querySelector(selector)?.getAttribute("aria-checked"),
            `${dialog} ${itemViewSwitch}`), "true")
        await click(`${dialog} button`, "Close")
        await waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "Event view closed")

        await click(eventCheckbox)
        await click(otherCheckbox)
        assert.deepEqual(await evaluate((...selectors) => selectors.map(selector =>
            document.querySelector(selector)?.getAttribute("aria-checked")), eventCheckbox, noteCheckbox, otherCheckbox),
        ["true", "false", "true"])
        await click("button", "Bulk actions")
        await click('[role="menuitem"]', "Delete")
        const readsBeforeDelete = libraryReads.length
        await click(`${dialog} button`, "Delete")
        await waitFor(() => libraryReads.length > readsBeforeDelete, "Library refetch after deleting an Event")
        await waitFor(() => evaluate((eventCheckbox, noteCheckbox, otherCheckbox) =>
            !document.querySelector(eventCheckbox) && !!document.querySelector(noteCheckbox) && !document.querySelector(otherCheckbox),
        eventCheckbox, noteCheckbox, otherCheckbox), "deleted rows gone and same-ID note preserved")
        assert.deepEqual(bulkDeletes, [[{ type: "event", id: sharedId }, { type: "note", id: otherNote.id }]])
    })
})

test("Event View shows the saved local schedule and guards drafts in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 55_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const point = {
        id: id(1021), type: "event", title: "Point event", description: null, start_time: "2026-01-03T23:15:00Z",
        timezone: "Europe/Prague", duration_minutes: null, repetition: null,
        reminders: [], exceptions: [], tags: [], created_at: stamp, updated_at: stamp,
    }
    const series = {
        ...point, id: id(1022), title: "Overnight series", description: "First line\nSecond line", start_time: "2026-03-28T22:30:00Z",
        duration_minutes: 240, repetition: { repetition_type: "weekly", interval: 2, target_day: ["mo", "sa"], until: "2026-04-04" },
        reminders: [0, 60, 75], tags: [fixture.tags[0].id],
    }
    const indefinite = {
        ...point, id: id(1023), title: "Daily event", duration_minutes: 30,
        repetition: { repetition_type: "daily", interval: 1, target_day: [], until: null },
    }
    const events = [point, series, indefinite]
    let seriesLinkReads = 0
    fixture.libraryResponse = send => send({ items: events, has_more: false })
    fixture.shortcutResponse = (send, route) => {
        const event = events.find(event => route === `/events/${event.id}`)
        if (event) {
            send(event)
            return true
        }
        if (route !== `/links/event/${series.id}`) return false
        if (++seriesLinkReads === 1) send({ detail: "Temporary link read error" }, 503)
        else send([{ item_type: "event", item_id: point.id, title: point.title, link_id: id(2021) }])
        return true
    }

    await withReliabilityBrowser(fixture.middleware, async (browser, libraryUrl) => {
        const { command, evaluate } = browser
        const ui = dashboardActions(browser)
        const dialog = ui.dialog
        const buttons = dialog + " button"
        const mode = dialog + " " + itemViewSwitch
        const titleInput = dialog + ' input[name="title"]'
        const toggle = () => ui.click("", mode)
        const opened = title => waitFor(() => evaluate((dialog, title) =>
            document.querySelector(dialog + ' [data-slot="dialog-title"]')?.textContent === title, dialog, title), title)
        const closed = () => waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "closed Event modal")
        const assertView = async () => {
            await waitFor(() => evaluate(mode => document.querySelector(mode)?.getAttribute("aria-checked") === "true", mode), "Event in View mode")
            assert.ok(await evaluate(dialog => {
                const modal = document.querySelector(dialog)
                return !modal.querySelector('input[name="title"], textarea, select, [role=combobox], [data-slot=dialog-footer]') &&
                    ![...modal.querySelectorAll("button")].some(button => ["Delete", "Cancel", "Save changes"].includes(button.textContent.trim()))
            }, dialog))
        }
        const schedule = () => evaluate(dialog => [...document.querySelectorAll(dialog + " dl > div")].map(row => ({
            label: row.querySelector("dt").textContent,
            text: row.querySelector("dd").textContent,
            times: [...row.querySelectorAll("time")].map(time => [time.dateTime, time.textContent]),
        })), dialog)

        await ui.viewport(320, 570)
        await command("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" })
        await command("Page.navigate", { url: libraryUrl })
        await ui.click(point.title, "button")
        await opened(point.title)
        await assertView()
        const pointSchedule = await schedule()
        assert.deepEqual(pointSchedule.map(row => row.label), ["Event date", "Time", "Recurrence"])
        assert.equal(pointSchedule[0].times[0][0], "2026-01-04")
        assert.deepEqual(pointSchedule[1].times, [[point.start_time, "00:15"]])
        assert.equal(pointSchedule[2].text, "Does not repeat.")
        assert.equal(await evaluate(dialog => document.querySelector(dialog + " dl").previousElementSibling, dialog), null)
        await ui.click("Close", buttons)
        await closed()

        await ui.click(indefinite.title, "button")
        await opened(indefinite.title)
        await assertView()
        const dailySchedule = await schedule()
        assert.equal(dailySchedule[0].times.length, 1)
        assert.deepEqual(dailySchedule[1].times.map(([, time]) => time), ["00:15", "00:45"])
        assert.equal(dailySchedule[2].text, "Repeats every day. No end date.")
        await ui.click("Close", buttons)
        await closed()

        await ui.click(series.title, "button")
        await opened(series.title)
        await assertView()
        await ui.click("Retry links", buttons)
        await waitFor(() => evaluate((dialog, point, tag) => {
            const header = document.querySelector(dialog + " [data-slot=dialog-header]")
            return header.textContent.includes(tag) && [...header.querySelectorAll("button")].some(button => button.textContent.trim() === point)
        }, dialog, point.title, fixture.tags[0].name), "saved tag and link badges in the header")
        assert.equal(await evaluate(dialog => document.querySelector(dialog + " dl").previousElementSibling?.textContent, dialog), series.description)
        const seriesSchedule = await schedule()
        assert.deepEqual(seriesSchedule.map(row => row.label), ["Event date", "Time", "Recurrence", "Reminders"])
        assert.deepEqual(seriesSchedule[0].times.map(([date]) => date), ["2026-03-28", "2026-03-29"])
        assert.deepEqual(seriesSchedule[1].times, [[series.start_time, "23:30"], ["2026-03-29T02:30:00Z", "04:30"]])
        assert.match(seriesSchedule[1].text, /Europe\/Prague/)
        const cutoff = await evaluate(() => new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" })
            .format(new Date("2026-04-04")))
        assert.equal(seriesSchedule[2].text, `Repeats every 2 weeks on Monday and Saturday until ${cutoff}.`)
        assert.deepEqual(await evaluate(dialog => [...document.querySelectorAll(dialog + " dl li")].map(item => item.textContent), dialog),
            ["At event start", "1 hour before", "75 minutes before"])
        assert.ok(await evaluate(dialog => {
            const modal = document.querySelector(dialog)
            const body = modal.querySelector(".overflow-y-auto.flex-1")
            return modal.getBoundingClientRect().width <= innerWidth && body.scrollWidth <= body.clientWidth
        }, dialog))

        await evaluate(mode => document.querySelector(mode).focus(), mode)
        await ui.key(" ", 32)
        await waitFor(() => evaluate(titleInput => document.querySelector(titleInput)?.value === "Overnight series", titleInput), "enter Edit by keyboard")
        assert.deepEqual(await evaluate(dialog => [...document.querySelectorAll(dialog + ' [data-slot=dialog-footer] button')]
            .map(button => button.textContent.trim()), dialog), ["Save changes", "Delete"])
        await evaluate(titleInput => {
            const field = document.querySelector(titleInput)
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Draft title")
            field.dispatchEvent(new Event("input", { bubbles: true }))
            window.confirmations = []
            window.confirm = message => {
                window.confirmations.push(message)
                return !!window.allowDiscard
            }
        }, titleInput)
        await ui.click("Close", buttons)
        await toggle()
        assert.equal(await evaluate(titleInput => document.querySelector(titleInput)?.value, titleInput), "Draft title")
        assert.deepEqual(await evaluate(() => window.confirmations), Array(2).fill("Discard unsaved changes to this event?"))
        await evaluate(() => { window.allowDiscard = true })
        await toggle()
        await assertView()
        await toggle()
        assert.equal(await evaluate(titleInput => document.querySelector(titleInput)?.value, titleInput), series.title)
        await toggle()
        await assertView()
        await ui.click(point.title, buttons)
        await opened(point.title)
        await assertView()
        await toggle()
        await evaluate(titleInput => {
            const field = document.querySelector(titleInput)
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Discarded Event title")
            field.dispatchEvent(new Event("input", { bubbles: true }))
        }, titleInput)
        await ui.click("Close", buttons)
        await closed()
        assert.equal(await evaluate(() => window.confirmations.at(-1)), "Discard unsaved changes to this event?")
    })
})

test("Event editor saves the series and preserves the draft across exclusions and partial writes in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 65_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const eventId = id(1010)
    const note = { id: id(1011), type: "note", title: "Reference note with a long title that must fit on a narrow screen" }
    const secondNote = { id: id(1012), type: "note", title: "Second reference" }
    const created = []
    const patches = []
    const exceptions = []
    const linkWrites = []
    const eventPath = `/events/${eventId}`
    const linkPath = `/links/event/${eventId}`
    let saved, links = [], rejectSecondLink = true, rejectLinkReadback = false, uncertainCreate = false, deleted = 0, libraryReads = 0
    let failCreateLink, holdRecoveryLinks, releaseRecoveryLinks

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        if (!url.pathname.startsWith("/fixture-api/")) return next()
        const route = url.pathname.slice("/fixture-api".length)
        const method = req.method
        const send = (payload, status = 200) => {
            if (res.destroyed) return
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(JSON.stringify(payload))
        }
        const readBody = async handler => {
            let body = ""
            for await (const chunk of req) body += chunk
            handler(JSON.parse(body))
        }

        if (route === "/library") {
            libraryReads++
            return send({ items: saved ? [{ ...saved, type: "event" }] : [], has_more: false, next_cursor: null })
        }
        if (route === "/events/" && method === "POST") {
            return void readBody(body => {
                created.push(body)
                saved = { id: eventId, exceptions: [], ...body, created_at: stamp, updated_at: stamp }
                setTimeout(() => {
                    if (uncertainCreate) send({ detail: "Could not confirm creation" }, 503)
                    else send({ inserted_id: eventId }, 201)
                }, 150)
            })
        }
        if (route === eventPath && method === "GET") return saved ? send(saved) : send({ detail: "Event not found" }, 404)
        if (route === eventPath && method === "PATCH") {
            return void readBody(body => {
                patches.push(body)
                saved = { ...saved, ...body }
                send(saved)
            })
        }
        if (route === eventPath && method === "DELETE") {
            deleted++
            saved = undefined
            links = []
            return send({ deleted: 1 })
        }
        if (route.startsWith(`${eventPath}/exceptions/`)) {
            const date = route.split("/").at(-1)
            exceptions.push([method, date])
            if (date === "2099-06-30") return send({
                code: "event_date_not_occurrence", detail: "2099-06-30 is not an occurrence of this event",
            }, 422)
            saved = { ...saved, exceptions: method === "PUT" ? [date] : [] }
            return send(saved)
        }
        if (route === "/links/items") return send([note, secondNote])
        if (route === linkPath) {
            if (rejectLinkReadback) {
                rejectLinkReadback = false
                return send({ detail: "Could not reload links" }, 503)
            }
            if (holdRecoveryLinks) {
                holdRecoveryLinks = false
                releaseRecoveryLinks = () => send(links)
                return
            }
            return send(links)
        }
        if (route === "/links/" && method === "POST") {
            return void readBody(body => {
                linkWrites.push(body)
                if (failCreateLink) {
                    holdRecoveryLinks = failCreateLink === "hold"
                    failCreateLink = undefined
                    return send({ detail: "Could not save the created event's link" }, 503)
                }
                if (body.item_b_id === secondNote.id && rejectSecondLink) {
                    rejectSecondLink = false
                    rejectLinkReadback = true
                    return send({ detail: "Could not confirm the link" }, 503)
                }
                const target = body.item_b_id === note.id ? note : secondNote
                links = [...links, { item_type: "note", item_id: target.id, title: target.title, link_id: id(2000 + links.length) }]
                return send({ id: links.at(-1).link_id }, 201)
            })
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async ({ evaluate, command }, libraryUrl) => {
        const dialog = '[data-slot="dialog-content"]'
        const title = `${dialog} input[name="title"]`
        const zone = `${dialog} select[id$="-zone"]`
        const button = `${dialog} button`
        const mode = `${dialog} ${itemViewSwitch}`
        const parts = '[data-slot="field-popover"]'
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const elements = [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length)
            const element = label === null ? elements[0] : elements.find(el => el.textContent.trim() === label)
            if (!element || element.disabled || element.getAttribute("aria-disabled") === "true") return false
            element.click()
            return true
        }, selector, label ?? null), label ?? selector)
        const fill = (selector, value) => waitFor(() => evaluate((selector, value) => {
            const el = document.querySelector(selector)
            if (!el || el.disabled) return false
            const prototype = el.tagName === "SELECT" ? HTMLSelectElement.prototype
                : el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(prototype, "value").set.call(el, value)
            const accepted = el.value === value || (el.type === "time" && el.value.startsWith(value))
            el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }))
            return accepted
        }, selector, value), selector)
        const text = value => waitFor(() => evaluate((dialog, value) =>
            document.querySelector(dialog)?.textContent.includes(value), dialog, value), value)
        const closed = () => waitFor(() => evaluate(dialog => !document.querySelector(dialog), dialog), "Event dialog closed")
        const edit = async () => {
            await click(mode)
            await waitFor(() => evaluate(title => !!document.querySelector(title), title), "Event edit fields")
        }
        const chooseLink = async name => {
            await fill(`${dialog} [placeholder="Search items to link..."]`, name)
            await click(`${dialog} [role="option"] span.truncate`, name)
        }

        await command("Page.navigate", { url: libraryUrl })
        await waitFor(() => evaluate(() => !!document.querySelector('header button[aria-label="Toggle theme"]')), "theme control ready", 60_000)
        await click("header button", "Toggle theme")
        await click('[role="menuitem"]', "Light")
        await click('button[aria-label="Add item"]')
        await click('[role="menuitem"]', "Event")
        await text("Create Event")
        await click(button, "Create")
        await text("Enter a title of 1 to 150 characters.")
        await waitFor(() => evaluate(() => document.documentElement.classList.contains("light")), "light theme")
        assert.deepEqual(await evaluate(dialog => [getComputedStyle(document.documentElement).colorScheme,
            getComputedStyle(document.querySelector(`${dialog} .overflow-y-auto.flex-1`)).scrollbarWidth], dialog), ["light", "thin"])
        await fill(title, "Study session")
        await fill(zone, "Europe/Prague")
        await fill(`${dialog} input[name="date"]`, "06/29/2099")
        await click(`${dialog} [aria-label="Choose start date"]`)
        const dateField = `${dialog} input[name="date"]`
        const changeLanguage = language => evaluate(async language => {
            const { i18n } = window.reliabilitySession
            await i18n.changeLanguage(language)
        }, language)
        await changeLanguage("cs")
        await waitFor(() => evaluate(selector => document.querySelector(selector)?.value === "29.06.2099", dateField), "Czech date format")
        await fill(dateField, "29.06.")
        await changeLanguage("en")
        await waitFor(() => evaluate(selector => document.querySelector(selector)?.value === "29.06.", dateField), "unfinished date is preserved")
        await fill(dateField, "06/29/2099")
        const selectedDay = '[data-slot="calendar"] [data-day="2099-06-29"] button'
        await waitFor(() => evaluate(selector => {
            const day = document.querySelector(selector)
            if (!day) return false
            day.focus()
            return document.activeElement === day
        }, selectedDay), "calendar day focused")
        await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 })
        await command("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 })
        await waitFor(() => evaluate(() => document.activeElement?.closest("[data-day]")?.getAttribute("data-day") === "2099-06-30"), "calendar moves to the next day by keyboard")
        const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 }
        await command("Input.dispatchKeyEvent", { ...space, type: "keyDown", text: " " })
        await command("Input.dispatchKeyEvent", { ...space, type: "keyUp" })
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} input[name="date"]`).value === "06/30/2099", dialog), "keyboard date selection")
        await fill(`${dialog} input[name="date"]`, "06/29/2099")
        await fill(`${dialog} input[name="time"]`, "9:30")
        await click(button, "Create")
        await text("Enter a 24-hour time in HH:mm format.")
        assert.equal(await evaluate(dialog => document.querySelector(`${dialog} input[name="time"]`).value, dialog), "9:30")
        await click(`${dialog} [aria-label="Choose start time"]`)
        await fill(`${parts} input[id$="-hours"]`, "10")
        await fill(`${parts} input[id$="-minutes"]`, "30")
        await click(`${parts} button`, "Done")
        await text("No duration")
        assert.equal(await evaluate(() => !!document.querySelector('[aria-label="Calculated end"]')), false)
        await click(`${dialog} button[aria-label^="Duration,"]`)
        await fill(`${parts} input[id$="-days"]`, "1")
        await fill(`${parts} input[id$="-hours"]`, "2")
        await fill(`${parts} input[id$="-minutes"]`, "15")
        await click(`${parts} button`, "Done")
        await text("1 d 2 h 15 min")

        await click(`${dialog} [data-slot="switch"]`)
        await fill(`${dialog} select[name="repeat.type"]`, "weekly")
        await click(`${dialog} [aria-label="Monday"]`)
        await click(`${dialog} [aria-label="Wednesday"]`)
        await fill(`${dialog} input[name="repeat.interval"]`, "2")
        await fill(`${dialog} select[name="repeat.end"]`, "until")
        await fill(`${dialog} input[name="repeat.until"]`, "06/29/2099")
        await click(`${dialog} [aria-label="Choose until date"]`)
        await waitFor(() => evaluate(() => document.querySelector('[data-slot="calendar"] [data-day="2099-06-28"] button')?.disabled), "cutoff picker disables dates before start")
        await click('[data-slot="calendar"] [data-day="2099-06-29"] button')
        await fill(`${dialog} input[name="repeat.until"]`, "07/14/2099")
        await text("Repeats every 2 weeks on Monday and Wednesday")

        await fill(`${dialog} select[id$="-reminder"]`, "0")
        await click(button, "Custom offset")
        await fill(`${parts} input[id$="-hours"]`, "0")
        await click(`${parts} button`, "Done")
        await waitFor(() => evaluate(parts => document.querySelector(parts)?.textContent.includes("This reminder is already set."), parts),
            "custom zero cannot duplicate the at-start preset")
        await fill(`${parts} input[id$="-hours"]`, "1")
        await fill(`${parts} input[id$="-minutes"]`, "15")
        await click(`${parts} button`, "Done")
        await text("75 minutes before")
        await fill(`${dialog} [aria-label="Search tags"]`, "Late tag")
        await click(`${dialog} [role="option"]`, "Late tag")
        await chooseLink(note.title)
        await evaluate(() => { window.confirm = () => false })
        await click(button, "Cancel")
        await text("Create Event")
        await waitFor(() => evaluate(dialog => {
            const create = [...document.querySelectorAll(`${dialog} button`)].find(el => el.textContent.trim() === "Create")
            if (!create || create.disabled) return false
            create.click()
            create.click()
            return true
        }, dialog), "submit twice in one browser turn")
        await closed()
        assert.deepEqual(created, [{
            title: "Study session", description: null, start_time: "2099-06-29T08:30:00Z", duration_minutes: 1575,
            timezone: "Europe/Prague", repetition: { repetition_type: "weekly", interval: 2, target_day: ["mo", "we"], until: "2099-07-14" },
            reminders: [0, 75], tags: [id(33)],
        }])
        assert.equal(linkWrites.length, 1)

        await command("Emulation.setDeviceMetricsOverride", { width: 360, height: 585, deviceScaleFactor: 1, mobile: false })
        await click("header button", "Toggle theme")
        await click('[role="menuitem"]', "Dark")
        await waitFor(() => evaluate(() => document.documentElement.classList.contains("dark")), "dark theme")
        await click("button", "Study session")
        await edit()
        await text("Saved schedule in Europe/Prague")
        await text(note.title)
        assert.equal(await evaluate(dialog => {
            const popup = document.querySelector(dialog)
            const body = popup.querySelector(".overflow-y-auto.flex-1")
            const footer = popup.querySelector('[data-slot="dialog-footer"]')
            const before = footer.getBoundingClientRect()
            body.scrollTop = body.scrollHeight
            const after = footer.getBoundingClientRect()
            return getComputedStyle(document.documentElement).colorScheme === "dark" && getComputedStyle(body).scrollbarWidth === "thin" &&
                popup.getBoundingClientRect().width <= innerWidth && body.scrollWidth <= body.clientWidth &&
                body.scrollTop > 0 && before.top === after.top && after.bottom <= innerHeight
        }, dialog), true)
        assert.deepEqual(await evaluate(dialog => [...document.querySelectorAll(`${dialog} [data-slot="field-description"].sr-only`)]
            .map(help => help.offsetWidth), dialog), [1, 1])
        await fill(title, "Edited series")
        await fill(zone, "UTC")
        await waitFor(() => evaluate(dialog => document.querySelector(`${dialog} input[name="time"]`).value.startsWith("08:30"), dialog), "timezone keeps the original instant")
        await fill(`${dialog} input[id$="-date"]:not([name])`, "06/30/2099")
        await click(button, "Exclude")
        await text("This event does not occur on the selected date.")
        await fill(`${dialog} input[id$="-date"]:not([name])`, "06/29/2099")
        await click(`${dialog} [aria-label="Choose occurrence date"]`)
        await click('[data-slot="calendar"] [data-day="2099-06-29"] button')
        await click(button, "Exclude")
        await waitFor(() => exceptions.length === 2 && saved.exceptions.length === 1, "saved exclusion")
        assert.equal(await evaluate(selector => document.querySelector(selector).value, title), "Edited series")
        await evaluate(() => { window.confirm = () => true })
        await click(mode)
        await text("Europe/Prague")
        await edit()
        assert.equal(await evaluate(selector => document.querySelector(selector).value, title), "Study session")
        await fill(title, "Edited series")
        await fill(zone, "UTC")
        await click(`${dialog} [aria-label="Restore 2099-06-29"]`)
        await waitFor(() => exceptions.length === 3 && saved.exceptions.length === 0, "exclusion restored")
        assert.deepEqual(exceptions, [["PUT", "2099-06-30"], ["PUT", "2099-06-29"], ["DELETE", "2099-06-29"]])
        assert.equal(await evaluate(selector => document.querySelector(selector).value, title), "Edited series")

        await chooseLink(secondNote.title)
        await click(button, "Save changes")
        await text("Could not reload links. Reload the current values before writing again.")
        assert.ok(await evaluate(mode => document.querySelector(mode)?.matches(':disabled, [data-disabled], [aria-disabled="true"]'), mode))
        await click(button, "Reload links")
        await text("Review the remaining link changes")
        assert.deepEqual(patches, [{ title: "Edited series", timezone: "UTC" }])
        assert.equal(await evaluate(selector => document.querySelector(selector).value, title), "Edited series")
        await click(button, "Save changes")
        await closed()
        assert.equal(patches.length, 1)
        assert.equal(links.length, 2)
        await click("button", "Edited series")
        await edit()
        await evaluate(() => { window.confirm = () => true })
        const readsBeforeDelete = libraryReads
        await click(button, "Delete")
        await closed()
        await waitFor(() => libraryReads > readsBeforeDelete, "Library refreshed after deleting the series")
        assert.equal(deleted, 1)
        assert.equal(links.length, 0)

        const historicalStart = "2025-10-26T01:30:21.123Z"
        saved = { ...created[0], id: eventId, title: "Historical appointment", start_time: historicalStart,
            duration_minutes: null, repetition: null, reminders: [], exceptions: [], created_at: stamp, updated_at: stamp }
        await command("Page.reload")
        await click("button", "Historical appointment")
        await edit()
        await text("No duration")
        await fill(zone, "America/New_York")
        await waitFor(() => evaluate(dialog => {
            const form = document.querySelector(dialog)
            return form.querySelector('input[name="date"]').value === "10/25/2025" &&
                form.querySelector('input[name="time"]').value === "21:30"
        }, dialog), "historical timezone change crosses a local date boundary")
        await click(button, "Save changes")
        await closed()
        assert.deepEqual(patches.at(-1), { timezone: "America/New_York" })
        assert.equal(saved.start_time, historicalStart)

        await click("button", "Historical appointment")
        await edit()
        await click(`${dialog} button[aria-label="Duration, No duration"]`)
        await fill(`${parts} input[id$="-minutes"]`, "30")
        await click(`${parts} button`, "Done")
        await text("Calculated end")
        await click(button, "Save changes")
        await closed()
        assert.deepEqual(patches.at(-1), { duration_minutes: 30 })

        await click("button", "Historical appointment")
        await edit()
        await click(`${dialog} button[aria-label="Duration, 30 min"]`)
        await click(`${parts} button`, "Remove duration")
        await text("No duration")
        assert.equal(await evaluate(() => !!document.querySelector('[aria-label="Calculated end"]')), false)
        await click(button, "Save changes")
        await closed()
        assert.deepEqual(patches.at(-1), { duration_minutes: null })
        assert.equal(saved.start_time, historicalStart)

        const createWithPendingLink = async (label, failure) => {
            failCreateLink = failure
            await click('button[aria-label="Add item"]')
            await click('[role="menuitem"]', "Event")
            await fill(title, label)
            await fill(`${dialog} input[name="date"]`, "06/29/2099")
            await fill(`${dialog} input[name="time"]`, "10:30")
            await chooseLink(note.title)
            await click(button, "Create")
            await text("Some links are pending. Switch to Edit to review them.")
            assert.equal(await evaluate(mode => document.querySelector(mode)?.getAttribute("aria-checked"), mode), "true")
            assert.equal(await evaluate(dialog => !!document.querySelector(dialog + " [data-slot=dialog-footer]"), dialog), false)
        }

        await createWithPendingLink("Discard pending link", "hold")
        await waitFor(() => releaseRecoveryLinks, "held recovery links")
        await evaluate(() => {
            window.pendingConfirmations = []
            window.confirm = message => {
                window.pendingConfirmations.push(message)
                return false
            }
        })
        await click(button, "Close")
        await text("Some links are pending. Switch to Edit to review them.")
        await edit()
        await click(mode)
        assert.deepEqual(await evaluate(() => window.pendingConfirmations), Array(2).fill("Discard unsaved changes to this event?"))
        await evaluate(() => { window.confirm = () => true })
        await click(mode)
        releaseRecoveryLinks()
        await waitFor(() => evaluate(dialog => !document.querySelector(dialog)?.textContent.includes("Loading links"), dialog), "recovery links loaded")
        await edit()
        assert.equal(await evaluate(dialog => document.querySelector(dialog + " button[type=submit]")?.disabled, dialog), true)
        assert.equal(await evaluate((dialog, note) => !!document.querySelector(dialog + ' [aria-label="Remove ' + note + '"]'), dialog, note.title), false)
        await click(button, "Close")
        await closed()

        await createWithPendingLink("Recover pending link", "retry")
        await edit()
        await waitFor(() => evaluate((dialog, note) => !!document.querySelector(dialog + ' [aria-label="Remove ' + note + '"]'), dialog, note.title), "restored link draft")
        await click(button, "Save changes")
        await closed()
        assert.equal(links.length, 1)

        uncertainCreate = true
        await click('button[aria-label="Add item"]')
        await click('[role="menuitem"]', "Event")
        await fill(title, "Unconfirmed draft")
        await fill(`${dialog} input[name="date"]`, "06/29/2099")
        await fill(`${dialog} input[name="time"]`, "10:30")
        await click(button, "Create")
        await text("Check the Library before creating another event")
        assert.deepEqual(await evaluate((dialog, title) => [
            document.querySelector(title).value,
            document.querySelector(`${dialog} button[type="submit"]`).disabled,
        ], dialog, title), ["Unconfirmed draft", true])
        assert.equal(created.length, 4)
        assert.equal(created.at(-1).duration_minutes, null)
        assert.equal(linkWrites.length, 6)
    })
})

test("Event reminders wait for complete pages, open the editor, and recover after inactivity in Chrome", {
    skip: executable ? false : "Set STUDYDESK_TEST_CHROME to a Chromium executable",
    timeout: 90_000,
}, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const minute = 60_000
    const duration = 28 * 24 * 60 * minute
    const eventId = id(1110)
    const eventPath = `/events/${eventId}`
    const queries = []
    let holdPage = true, releasePage, returned = 0, patches = 0
    let saved = {
        id: eventId, title: "Math exam", description: "", tags: [], reminders: [40320],
        start_time: new Date(Date.now() + duration - 4 * minute).toISOString(), duration_minutes: null, end_time: null,
        timezone: "Europe/Prague", repetition: null, exceptions: [], created_at: stamp, updated_at: stamp,
    }
    let extra

    function middleware(req, res, next) {
        const url = new URL(req.url, "http://fixture")
        const route = url.pathname.slice("/fixture-api".length)
        function send(data, headers = {}) {
            if (res.destroyed) return
            res.writeHead(200, { "Content-Type": "application/json", ...headers })
            res.end(JSON.stringify(data))
        }
        if (route === "/events/occurrences") {
            queries.push(Object.fromEntries(url.searchParams))
            const occurrence = { ...saved, event_id: eventId, is_repeating: false }
            if (!url.searchParams.has("cursor")) return send([occurrence], { "X-Has-More": "true", "X-Next-Cursor": "second" })
            const finish = () => { returned++; send(extra ? [extra] : [], { "X-Has-More": "false" }) }
            if (holdPage) { releasePage = finish; return }
            return finish()
        }
        if (route === eventPath && req.method === "GET") return send(saved)
        if (route === eventPath && req.method === "PATCH") {
            void (async () => {
                let body = ""
                for await (const chunk of req) body += chunk
                saved = { ...saved, ...JSON.parse(body) }
                patches++
                send(saved)
            })()
            return
        }
        return fixture.middleware(req, res, next)
    }

    await withReliabilityBrowser(middleware, async ({ command, evaluate }, libraryUrl) => {
        const toastSelector = '[data-slot="toast"]:not([data-ending-style])'
        const dialog = '[data-slot="dialog-content"]'
        const ledgerKey = `studydesk:event-reminders:delivered:v1:${id(901)}`
        const delivered = () => evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]").length, ledgerKey)
        const hasToast = name => evaluate((selector, name) => [...document.querySelectorAll(selector)].some(el =>
            el.querySelector('[data-slot="toast-title"]')?.textContent === name), toastSelector, name)
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el =>
                el.getClientRects().length && !el.disabled && (label == null || el.textContent.trim() === label))
            if (!element) return false
            element.click()
            return true
        }, selector, label), label ?? selector)
        const fill = (selector, value) => evaluate((selector, value) => {
            const element = document.querySelector(selector)
            if (element instanceof HTMLSelectElement) element.value = value
            else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, value)
            element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }))
        }, selector, value)

        await command("Page.navigate", { url: libraryUrl })
        await waitFor(() => releasePage, "second occurrence page")
        assert.equal(await hasToast("Math exam"), false)
        assert.equal(await delivered(), 0)
        assert.equal(queries[0].range_start, queries[1].range_start)
        assert.equal(queries[0].range_end, queries[1].range_end)
        assert.equal(queries[1].limit, "250")
        assert.ok(Date.parse(queries[0].range_end) > Date.parse(saved.start_time))
        holdPage = false
        releasePage()
        await waitFor(async () => await delivered() === 1, "visible missed reminder")
        assert.match(await evaluate(selector => document.querySelector(selector)?.textContent, toastSelector), /Missed reminder.*Starts in 28 days/)
        await click(`${toastSelector} button`, "Open Event")
        await openedInView(evaluate, dialog, "Math exam")
        await click(`${dialog} ${itemViewSwitch}`)
        await waitFor(() => evaluate(selector => document.querySelector(selector)?.value === "Math exam", `${dialog} input[name="title"]`), "Event edit from reminder")

        await fill(`${dialog} input[name="title"]`, "Updated exam")
        await click(`${dialog} button`, "Custom offset")
        const parts = '[data-slot="field-popover"]'
        await waitFor(() => evaluate(selector => !!document.querySelector(selector), `${parts} input[id$="-days"]`), "custom reminder control")
        await fill(`${parts} input[id$="-days"]`, "27")
        await fill(`${parts} input[id$="-hours"]`, "23")
        await fill(`${parts} input[id$="-minutes"]`, "59")
        await click(`${parts} button`, "Done")
        await click(`${dialog} button`, "Save changes")
        await waitFor(() => patches === 1, "Event schedule update")
        await waitFor(() => evaluate(selector => !document.querySelector(selector), dialog), "Event modal closed after save")
        await waitFor(async () => await hasToast("Updated exam") && await delivered() === 2, "new offset delivered after edit")
        assert.deepEqual(saved.reminders, [40320, 40319])

        const beforeReload = returned
        await command("Page.reload")
        await waitFor(() => returned > beforeReload, "schedule refreshed after reopening")
        await waitFor(() => evaluate(() => [...document.querySelectorAll('h1')].some(el => el.textContent === 'Library')), "Library after reload")
        assert.equal(await hasToast("Updated exam"), false)
        assert.equal(await delivered(), 2)

        await evaluate(() => {
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" })
            document.dispatchEvent(new Event("visibilitychange"))
        })
        extra = { ...saved, event_id: id(1111), title: "While away", start_time: new Date(Date.now() - 3 * minute).toISOString(), reminders: [0] }
        await evaluate(() => window.dispatchEvent(new Event("focus")))
        assert.equal(await hasToast("While away"), false)
        await evaluate(() => {
            delete document.visibilityState
            document.dispatchEvent(new Event("visibilitychange"))
        })
        await waitFor(async () => await hasToast("While away") && await delivered() === 3, "missed reminder on return")
        assert.match(await evaluate(selector => document.querySelector(selector)?.textContent, toastSelector), /Started 3 minutes ago/)
        await evaluate(() => {
            const readClock = Date.now.bind(Date)
            Date.now = () => readClock() + 120_000
        })
        await waitFor(() => evaluate(selector => document.querySelector(selector)?.textContent.includes("Started 5 minutes ago"), toastSelector),
            "relative text updates while the reminder is visible")
        await evaluate(() => window.reliabilitySession.logout())
        await waitFor(() => evaluate(() => location.pathname === "/login"), "session logout")
        assert.equal(await hasToast("While away"), false)
        const afterLogout = returned
        await evaluate(() => window.dispatchEvent(new Event("focus")))
        assert.equal(returned, afterLogout)
    })
})

test("GIFT Library import requires subset consent, retries the new quiz, and downloads its answer key", { skip: !executable }, async () => {
    const fixture = makeFixture()
    fixture.authStatus = 200
    const newId = id(787)
    const existing = { id: id(788), type: "form", title: "Existing quiz", tags: [], created_at: stamp, updated_at: stamp }
    let form
    let posts = 0
    const puts = []
    const writes = (req, res, next) => {
        const route = new URL(req.url, "http://fixture").pathname
        const send = (payload, status = 200) => {
            res.writeHead(status, { "Content-Type": "application/json" })
            res.end(JSON.stringify(payload))
        }
        if (route === "/fixture-api/forms/" && req.method === "POST") {
            posts++
            let raw = ""
            req.on("data", part => { raw += part })
            req.on("end", () => {
                form = { ...JSON.parse(raw), id: newId, type: "form", questions: [], questions_version: 1,
                    created_at: stamp, updated_at: stamp }
                send({ inserted_id: newId }, 201)
            })
            return
        }
        const formRoute = `/fixture-api/forms/${newId}`
        if (route === `${formRoute}/questions` && req.method === "PUT") {
            let raw = ""
            req.on("data", part => { raw += part })
            req.on("end", () => {
                const input = JSON.parse(raw)
                puts.push(input)
                if (puts.length === 1) return send({ detail: "Temporary failure before save" }, 503)
                form = { ...form, questions: input.questions, questions_version: 2 }
                send(form)
            })
            return
        }
        if (route === formRoute && req.method === "GET") return send(form)
        if (route === `${formRoute}/responses`) return send({ items: [], has_more: false, results_revision: 0 })
        fixture.middleware(req, res, next)
    }
    fixture.libraryResponse = send => send({ items: [existing, ...(form ? [form] : [])], has_more: false })

    await withReliabilityBrowser(writes, async ({ command, evaluate }, libraryUrl, profile) => {
        const dialog = '[data-slot="dialog-content"]'
        const click = (selector, label) => waitFor(() => evaluate((selector, label) => {
            const element = [...document.querySelectorAll(selector)].find(el =>
                !el.matches(":disabled") && (!label || el.textContent.trim() === label))
            if (!element) return false
            element.click()
            return true
        }, selector, label), `click ${label ?? selector}`)
        const text = value => waitFor(() => evaluate(value => document.body.textContent.includes(value), value), value)
        const disabled = label => evaluate((dialog, label) =>
            [...document.querySelectorAll(`${dialog} button`)].find(button => button.textContent.trim() === label)?.disabled,
        dialog, label)
        const file = (source, name) => evaluate((source, name, dialog) => {
            const input = document.querySelector(`${dialog} input[type=file]`)
            const transfer = new DataTransfer()
            transfer.items.add(new File([source], name))
            input.files = transfer.files
            input.dispatchEvent(new Event("change", { bubbles: true }))
        }, source, name, dialog)
        await command("Page.navigate", { url: libraryUrl })
        await click('button[aria-label="Add item"]')
        await click('[role="menuitem"]', "Import GIFT")
        await text("Choose a UTF-8 .gift or .txt file")
        await file("Essay {}", "unsupported.gift")
        await text("No supported questions are available to import.")
        assert.equal(await disabled("Create quiz"), true)
        await file("Dům {~household =house}\n\nBroken {T\n\nDva je liché. {FALSE}\n\nSelect both {~%50%a ~c ~%50%b}", "Český kvíz.txt")
        await text("1 question will be skipped")
        await text("Line 3")
        const name = `${dialog} input:not([type=file])`
        assert.equal(await evaluate(name => document.querySelector(name).value, name), "Český kvíz")
        assert.equal(await evaluate(dialog => [...document.querySelectorAll(`${dialog} ol li span`)]
            .filter(span => span.textContent === "(Correct)").length, dialog), 4)
        assert.equal(await disabled("Create quiz"), true)
        assert.equal(posts, 0)
        await evaluate(name => {
            const input = document.querySelector(name)
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Český kvíz – nový")
            input.dispatchEvent(new Event("input", { bubbles: true }))
        }, name)
        await click(`${dialog} [role="checkbox"]`)
        await click(`${dialog} button`, "Create quiz")
        await text("The new quiz was created, but its questions could not be confirmed.")
        await click(`${dialog} button`, "Check and retry save")
        await text("Quiz imported.")
        assert.equal(posts, 1)
        assert.equal(puts.length, 2)
        assert.deepEqual(puts[0], puts[1])
        assert.equal(form.title, "Český kvíz – nový")
        assert.deepEqual(form.questions.map(({ input_type, correct_options }) => [input_type, correct_options]), [
            ["single_choice", [2]], ["true_false", [2]], ["multiple_choice", [1, 3]],
        ])
        await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 720, deviceScaleFactor: 1, mobile: false })
        await click('button[aria-label="Open quiz Český kvíz – nový"]')
        await click(`${dialog} button`, "Export GIFT")
        await text("The downloaded GIFT file includes the correct answers.")
        await text("Quiz settings, descriptions, tags, links, and attempt history are left out.")
        assert.ok(await evaluate(dialog => {
            const button = [...document.querySelectorAll(`${dialog} button`)].find(button => button.textContent === "Download GIFT")
            const bounds = button.getBoundingClientRect()
            return bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth
        }, dialog))
        await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: profile })
        await click(`${dialog} button`, "Download GIFT")
        const downloaded = await waitFor(() => readFile(path.join(profile, "Český kvíz – nový.gift")), "UTF-8 GIFT download")
        const source = new TextDecoder("utf-8", { fatal: true }).decode(downloaded)
        const { parseGift } = await import("../src/lib/gift.js")
        assert.ok(sameQuestions(parseGift(source).questions, form.questions))
    })
})
