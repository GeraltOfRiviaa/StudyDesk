import { fetchContainers } from "@/api/containersApi"
import { fetchLibrary } from "@/api/libraryApi"
import { getItemLinks } from "@/api/linkApi"
import { getForm, listFormResults } from "@/api/formsApi"
import { getNote } from "@/api/notesApi"
import { getFile } from "@/api/filesApi"
import { getEvent } from "@/api/eventsApi"
import { browserTimezone, localEventStart } from "@/lib/eventFields"

const target = (name, scope = "") => `${scope}[data-tour="${name}"]`
const tile = (type, view) => state => target(`${type}-${view}`, `[data-tour-container="${CSS.escape(state[`${type}-${view}`]?.id ?? "")}"]`)
const withinTile = (type, view, selector) => state => `${tile(type, view)(state)} ${selector(state)}`
const explain = (text, name, options) => ({
    text, target: typeof name === "function" ? name : () => target(name), ...options,
})
const click = (text, name, options) => explain(text, name, { click: true, ...options })
const action = (text, name, action, accept, options) => explain(text, name, { action, accept, ...options })
const dashboard = () => "/"
const library = () => "/library"
const rowFor = type => state => `[data-tour="library-row"][data-tour-item="${CSS.escape(state[type]?.id ?? "")}"]`
const formRoute = page => state => `/forms/${encodeURIComponent(state.form.id)}/${page}`
const noFilters = item => !item.filter_tags?.length && !item.filter_query && !item.filter_match
const isNoteLink = (link, note) => link.item_type === "note" && link.item_id === note.id && link.manual !== false

async function snapshot(signal) {
    return (await fetchContainers({ signal })).items
}

async function items(collection, signal) {
    return (await fetchLibrary({ collections: [collection], limit: 30, signal })).items
}

async function confirmedContainer(state, type, view, signal) {
    const container = state[`${type}-${view}`]
    return (await snapshot(signal)).find(item => item.id === container?.id && item.type === type && item.view === view)
}

function containerSteps(state, type, view, existing) {
    const key = `${type}-${view}`
    if (existing) {
        state[key] = existing
        return [explain("savedContainer", tile(type, view), { path: dashboard })]
    }
    const accept = (item, state) => {
        if (item.type !== type || item.view !== view || !noFilters(item)) return false
        state[key] = item
        return true
    }
    return [
        ...(location.pathname === "/" && document.querySelector(target("dashboard-add"))
            ? [] : [click("edit", "dashboard-edit", { path: dashboard })]),
        click("addContainer", "dashboard-add", { path: dashboard }),
        click(`type_${type}`, `container-type-${type}`, { modal: true }),
        view === "single"
            ? action("view_single", "container-view-single", "container-added", accept, { modal: true })
            : click(`view_${view}`, `container-view-${view}`, { modal: true }),
        ...(view === "single" ? [] : [
            action("nameContainer", "container-details", "container-added", accept, { modal: true }),
        ]),
        explain("moveResize", tile(type, view)),
        action("saveLayout", "dashboard-save", "layout-saved", () => true),
    ]
}

function createInLibrary(type, modalSteps) {
    return [
        explain("library", "library", { path: library }),
        click("addItem", "library-add"),
        click(`create_${type}`, `library-create-${type}`),
        ...modalSteps,
    ]
}

function capture(type) {
    return (item, state) => {
        state[type] = item
        return Boolean(item?.id)
    }
}

function noteSteps() {
    return createInLibrary("note", [
        explain("noteEditor", "note-editor", { modal: true }),
        action("noteTags", "note-create", "note-created", capture("note"), { modal: true }),
    ])
}

export const walkthroughs = [
    {
        id: "note_table",
        async verify(state, signal) {
            const container = await confirmedContainer(state, "note", "table", signal)
            return container && noFilters(container)
        },
        async plan(state, signal) {
            const containers = await snapshot(signal)
            return [
                explain("dashboard", "dashboard", { path: dashboard }),
                ...containerSteps(state, "note", "table", containers.find(item => item.type === "note" && item.view === "table" && noFilters(item))),
                explain("noteTableReady", tile("note", "table")),
            ]
        },
    },
    {
        id: "note",
        async verify(state, signal) {
            const [note, container] = await Promise.all([
                getNote(state.note.id, { signal }), confirmedContainer(state, "note", "table", signal),
            ])
            return note.tags.length > 0 && container && noFilters(container)
        },
        async plan(state, signal) {
            const [containers, notes] = await Promise.all([snapshot(signal), items("notes", signal)])
            state.note = notes.find(item => item.tags?.length)
            const draftNote = notes[0]
            const editSteps = draftNote ? [
                click("openNote", state => `${rowFor("note")({ ...state, note: draftNote })} ${target("library-open")}`,
                    { path: () => "/library?collections=notes" }),
                click("editNote", "note-view-switch", { modal: true }),
                explain("noteEditor", "note-editor", { modal: true }),
                action("saveNoteTags", "note-update", "note-saved", capture("note"), { modal: true }),
            ] : noteSteps()
            return [
                ...containerSteps(state, "note", "table", containers.find(item => item.type === "note" && item.view === "table" && noFilters(item))),
                ...(state.note ? [] : editSteps),
                explain("noteInTable", withinTile("note", "table", rowFor("note")), { path: dashboard }),
                explain("tableControls", withinTile("note", "table", () => target("listing-toolbar"))),
            ]
        },
    },
    {
        id: "file_catalog",
        async verify(state, signal) {
            const [links, file, container] = await Promise.all([
                getItemLinks("file", state.file.id, { signal }), getFile(state.file.id, { signal }),
                confirmedContainer(state, "file", "catalog", signal),
            ])
            return file.tags.length > 0 && !!container && links.some(link => isNoteLink(link, state.note))
        },
        async plan(state, signal) {
            const [containers, notes, files] = await Promise.all([snapshot(signal), items("notes", signal), items("files", signal)])
            state.file = files[0]
            const links = state.file ? await getItemLinks("file", state.file.id, { signal }) : []
            state.note = notes.find(note => links.some(link => isNoteLink(link, note))) ?? notes[0]
            const related = state.note && state.file?.tags?.length && links.some(link => isNoteLink(link, state.note))
            const fileCard = withinTile("file", "catalog", state =>
                `[data-tour="catalog-card"][data-tour-item="${CSS.escape(state.file?.id ?? "")}"]`)
            return [
                ...containerSteps(state, "file", "catalog", containers.find(item => item.type === "file" && item.view === "catalog" && noFilters(item))),
                ...(state.note ? [] : noteSteps()),
                ...(state.file ? [] : createInLibrary("file", [
                    action("chooseFile", "file-picker", "file-created", capture("file"), { modal: true }),
                ])),
                click("fileInLibrary", state => `${rowFor("file")(state)} ${target("library-open")}`, {
                    path: () => "/library?collections=files",
                }),
                explain("filePreview", "file-preview", { modal: true }),
                ...(related ? [
                    click("closePreview", "item-dialog-close", { modal: true }),
                ] : [
                    click("editFile", "file-view-switch", { modal: true }),
                    action("fileRelations", "file-relations", "file-saved", (file, state) =>
                        file.id === state.file.id && file.tags.length > 0 &&
                        file.links.some(link => isNoteLink(link, state.note)), { modal: true }),
                ]),
                explain("fileInCatalog", fileCard, { path: dashboard }),
            ]
        },
    },
    {
        id: "calendar",
        async verify(state, signal) {
            const [event, container] = await Promise.all([
                getEvent(state.event.id, { signal }), confirmedContainer(state, "event", "calendar", signal),
            ])
            return !!event.reminders.length && !!container
        },
        async plan(state, signal) {
            const [containers, events] = await Promise.all([snapshot(signal), items("events", signal)])
            const reusable = events[0] && await getEvent(events[0].id, { signal }).catch(error => {
                if (error?.status !== 404) throw error
                return null
            })
            function remember(event, state) {
                return capture("event")({ ...event,
                    date: localEventStart(event.start_time, browserTimezone()).date,
                }, state)
            }
            if (reusable) remember(reusable, state)
            return [
                ...containerSteps(state, "event", "calendar", containers.find(item => item.type === "event" && item.view === "calendar" && noFilters(item))),
                ...(state.event ? [] : [
                    click("addEvent", withinTile("event", "calendar", () => target("listing-add"))),
                    explain("eventDate", "event-fields", { modal: true }),
                    action("eventReminder", "event-create", "event-created", remember, { modal: true }),
                ]),
                ...(reusable && !reusable.reminders.length ? [
                    click("openEvent", state => `${rowFor("event")(state)} ${target("library-open")}`,
                        { path: () => "/library?collections=events" }),
                    click("editEvent", "event-view-switch", { modal: true }),
                    action("saveEventReminder", "event-update", "event-saved", remember, { modal: true }),
                ] : []),
                explain("calendarNavigation", withinTile("event", "calendar", () => target("calendar-navigation")), { path: dashboard }),
                explain("eventInCalendar", withinTile("event", "calendar", state =>
                    `[data-tour="calendar-day"][data-tour-events~="${CSS.escape(state.event?.id ?? "")}"]`)),
            ]
        },
    },
    {
        id: "quiz",
        async verify(state, signal) {
            const [form, results, container] = await Promise.all([
                getForm(state.form.id, { signal }), listFormResults(state.form.id, { signal, limit: 1 }),
                confirmedContainer(state, "form", "single", signal),
            ])
            return !!form.questions.length && !!results.items.length && container?.item_id === state.form.id
        },
        async plan(state, signal) {
            const [containers, forms] = await Promise.all([snapshot(signal), items("forms", signal)])
            const shortcut = containers.find(item => item.type === "form" && item.view === "single" && forms.some(form => form.id === item.item_id))
            state.form = forms.find(form => form.id === shortcut?.item_id) ?? forms[0]
            const [detail, results] = state.form ? await Promise.all([
                getForm(state.form.id, { signal }), listFormResults(state.form.id, { signal, limit: 1 }),
            ]) : []
            const available = !!detail?.questions?.length
            const attempted = available && !!results?.items?.length
            const assigned = containers.find(item => item.type === "form" && item.view === "single" && item.item_id === state.form?.id)
            const empty = containers.find(item => item.type === "form" && item.view === "single" && !item.item_id)
            return [
                ...(state.form ? [] : createInLibrary("form", [
                    action("formDetails", "form-create", "form-created", capture("form"), { modal: true }),
                ])),
                ...(available ? [
                    explain("existingQuestions", "question-builder", { path: formRoute("questions") }),
                ] : [
                    action("questions", "question-builder", "questions-saved",
                        (form, state) => form.id === state.form.id && form.questions.length > 0, { path: formRoute("questions") }),
                ]),
                ...(attempted ? [] : [
                    click("openTest", "questions-test", { arrivesAt: formRoute("test") }),
                    click("beginTest", "test-begin"),
                    action("submitTest", "form-test", "attempt-submitted", (id, state) => id === state.form.id),
                ]),
                explain("results", "form-results", { path: formRoute("results") }),
                ...containerSteps(state, "form", "single", assigned ?? empty),
                ...(assigned ? [] : [
                    click("selectForm", withinTile("form", "single", () => target("single-settings"))),
                    action("assignForm", "single-picker", "single-saved",
                        (item, state) => item.id === state["form-single"]?.id && item.item_id === state.form.id, { modal: true }),
                ]),
                explain("quizReady", tile("form", "single")),
            ]
        },
    },
]
