import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Command, CommandInput, CommandGroup, CommandItem, CommandList } from "@/components/ui/command"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { TagSelector } from "@/components/tags/TagSelector"
import { useDebounce } from "@/hooks/useDebounce"
import { useLibrary, useLibrarySequence } from "@/hooks/useLibrary"
import { ITEM_TYPES } from "@/lib/itemTypes"
import { matchModes, sortOptions } from "@/lib/libraryFilterOptions"
import {
    changeFilterMatch, changeFilterTags, containerSettings, containerViews, MAX_CONTAINER_TEXT,
    MAX_FILTER_TAGS, settingsPatch, VIEW_LABELS,
} from "@/lib/dashboardSettings"

function ContainerDialog({ title, description, working, trigger, onClose, children }) {
    return (
        <Dialog open onOpenChange={open => { if (!open && !working) onClose() }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={false} finalFocus={trigger}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {children}
            </DialogContent>
        </Dialog>
    )
}

function SelectField({ label, value, options, onChange }) {
    return (
        <label className="grid gap-1.5 font-medium">
            {label}
            <select className="h-9 min-w-0 rounded-md border bg-background px-2 font-normal focus-visible:outline-ring"
                value={value} onChange={event => onChange(event.target.value)}>
                {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
            </select>
        </label>
    )
}

function TitleField({ value, onChange }) {
    return (
        <label className="grid gap-1.5 font-medium">
            Container title
            <Input required maxLength={MAX_CONTAINER_TEXT} value={value} onChange={event => onChange(event.target.value)} />
        </label>
    )
}

export function CreateContainerDialog({ working, trigger, onClose, onAdd }) {
    const [title, setTitle] = useState("")
    const [type, setType] = useState("note")
    const [view, setView] = useState("table")
    const [message, setMessage] = useState("")
    async function submit(event) {
        event.preventDefault()
        if (working || !title.trim()) return
        const result = await onAdd({ title: title.trim(), type, view })
        if (result?.close) onClose()
        else if (result?.message) setMessage(result.message)
    }

    return (
        <ContainerDialog title="Add container" description="The container is added immediately with a layout for each breakpoint."
            working={working} trigger={trigger} onClose={onClose}>
            <form onSubmit={submit} className="grid gap-4">
                <fieldset disabled={working} className="grid gap-4">
                    <TitleField value={title} onChange={setTitle} />
                    <SelectField label="Item type" value={type}
                        options={Object.values(ITEM_TYPES).map(item => ({ value: item.type, label: item.label }))}
                        onChange={type => {
                            setType(type)
                            const views = containerViews(type)
                            if (!views.includes(view)) setView(views[0])
                        }} />
                    <SelectField label="View" value={view} onChange={setView}
                        options={containerViews(type).map(value => ({ value, label: VIEW_LABELS[value] }))} />
                </fieldset>
                {message && <p role="alert" className="text-destructive">{message}</p>}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose} disabled={working}>Cancel</Button>
                    <Button type="submit" disabled={working || !title.trim()}>{working ? "Adding…" : "Add container"}</Button>
                </DialogFooter>
            </form>
        </ContainerDialog>
    )
}

export function RemoveContainerDialog({ item, working, trigger, onClose, onRemove }) {
    const [message, setMessage] = useState("")
    async function remove() {
        const result = await onRemove(item.id)
        if (result?.close) onClose()
        else if (result?.message) setMessage(result.message)
    }

    return (
        <ContainerDialog title="Remove container?" description={`Remove “${item.title}” from the Dashboard? Its displayed items will be kept.`}
            working={working} trigger={trigger} onClose={onClose}>
            {message && <p role="alert" className="text-destructive">{message}</p>}
            <DialogFooter>
                <Button type="button" variant="outline" onClick={onClose} disabled={working}>Cancel</Button>
                <Button type="button" variant="destructive" onClick={remove} disabled={working}>
                    {working ? "Removing…" : "Remove container"}
                </Button>
            </DialogFooter>
        </ContainerDialog>
    )
}

function SingleItemPicker({ type, value, onChange, disabled }) {
    const [search, setSearch] = useState("")
    const [picked, setPicked] = useState(null)
    const term = search.trim()
    const query = useDebounce(term, 300)
    const collection = ITEM_TYPES[type].collection
    const sequence = useLibrarySequence(`${type}:${query}`)
    const matches = useLibrary({ collections: [collection], q: query }, !disabled && term === query, sequence.id)
    const known = picked?.id === value ? picked : matches.items.find(item => item.id === value)
    const selected = useLibrary({ collections: [collection], ids: value ? [value] : [] }, !!value && !known && !disabled,
        "container-selected")
    const chosen = known ?? selected.items.find(item => item.id === value)
    return (
        <fieldset className="grid gap-2" disabled={disabled}>
            <legend className="mb-1.5 font-medium">Selected item</legend>
            {value && (
                <div className="flex items-center justify-between gap-2">
                    <span className="truncate">{chosen?.title ?? (selected.hasData || selected.isError
                        ? "Saved item is unavailable" : "Loading selected item…")}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => onChange(null)}>Clear item</Button>
                </div>
            )}
            <Command shouldFilter={false}>
                <CommandInput aria-label="Search items" placeholder={`Search ${ITEM_TYPES[type].pluralLabel.toLowerCase()}`}
                    value={search} onValueChange={setSearch} disabled={disabled} onKeyDown={event => {
                        if (event.key === "Enter" && (term !== query || !matches.items.length)) event.preventDefault()
                    }} />
                <CommandList className="max-h-36 overflow-auto">
                    {term === query && (
                        <CommandGroup>
                            {matches.items.map(item => (
                                <CommandItem key={item.id} value={item.id} disabled={disabled} onSelect={() => {
                                    setPicked(item)
                                    onChange(item.id)
                                }}>{item.title}</CommandItem>
                            ))}
                        </CommandGroup>
                    )}
                </CommandList>
            </Command>
            {(term !== query || matches.fetchStatus === "fetching") && <p role="status">Loading items…</p>}
            {term === query && matches.isSuccess && !matches.items.length && <p>No matching items.</p>}
            {term === query && (matches.isError || matches.hasInvalidCursor) && (
                <Button type="button" variant="outline" size="sm" onClick={matches.hasInvalidCursor ? sequence.restart : matches.refetch}>
                    Retry item search
                </Button>
            )}
            {term === query && matches.nextCursor && (
                <Button type="button" variant="outline" size="sm" disabled={matches.isFetchingNextPage} onClick={matches.fetchNextPage}>
                    Load more items
                </Button>
            )}
        </fieldset>
    )
}

function ContainerFilters({ view, draft, setDraft, disabled }) {
    const change = (key, value) => setDraft(previous => ({ ...previous, [key]: value }))
    const usesSearch = view === "table" || view === "catalog"
    return (
        <>
            <SelectField label="Tag matching" value={draft.filter_match ?? ""} options={[
                { value: "", label: "No tag restriction" },
                ...matchModes.map(option => ({ ...option, disabled: option.value !== "none" && !draft.filter_tags.length })),
            ]} onChange={value => setDraft(previous => changeFilterMatch(previous, value || null))} />
            {draft.filter_match !== "none" && (
                <fieldset>
                    <legend className="mb-1.5 font-medium">Filter tags</legend>
                    <TagSelector allowCreate={false} disabled={disabled} value={draft.filter_tags}
                        maxTags={MAX_FILTER_TAGS} onChange={values => setDraft(previous => changeFilterTags(previous, values))} />
                </fieldset>
            )}
            {usesSearch && (
                <>
                    <label className="grid gap-1.5 font-medium">
                        Filter by item title
                        <Input maxLength={MAX_CONTAINER_TEXT} value={draft.filter_query}
                            onChange={event => change("filter_query", event.target.value)} />
                    </label>
                    <SelectField label="Sort by" value={draft.sort} onChange={value => change("sort", value)}
                        options={[...sortOptions, { value: "tags", label: "Tags" }]} />
                    <SelectField label="Sort order" value={draft.order} onChange={value => change("order", value)}
                        options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]} />
                </>
            )}
        </>
    )
}

export function ContainerSettingsDialog({ item, trigger, working, onClose, onSave, onDirty, listingDrafts }) {
    const [localBase, setBase] = useState(() => containerSettings(item))
    const [localDraft, setLocalDraft] = useState(localBase)
    const [localMessage, setMessage] = useState("")
    const [localUnresolved, setUnresolved] = useState(false)
    const shared = listingDrafts?.get(item)
    const { base, draft, message, unresolved } = shared ?? {
        base: localBase, draft: localDraft, message: localMessage, unresolved: localUnresolved,
    }
    const setDraft = shared ? update => listingDrafts.change(item, update) : setLocalDraft
    const desired = draft.title === base.title ? draft : { ...draft, title: draft.title.trim() }
    const patch = settingsPatch(item.view, base, desired)
    const dirty = Object.keys(patch).length > 0
    useEffect(() => { onDirty(dirty || unresolved) }, [dirty, unresolved, onDirty])

    async function save(checkOnly = false) {
        if (working || !desired.title || (!dirty && !unresolved)) return
        if (shared) {
            const result = await listingDrafts.save(item, checkOnly)
            if (result?.close) onClose()
            return
        }
        const result = await onSave(item, base, desired, checkOnly)
        if (!result) return
        if (result.close) {
            onClose()
            return
        }
        setUnresolved(!!result.unresolved)
        setMessage(result.message ?? "")
        if (result.saved) {
            const latest = containerSettings(result.saved)
            setBase(latest)
            setDraft({ ...latest, ...patch })
        }
    }

    function cancel() {
        if (!unresolved || window.confirm("The settings update could still take effect. Close settings?")) {
            if (shared) listingDrafts.cancel(item.id)
            onClose()
        }
    }

    return (
        <ContainerDialog title="Container settings" description={`${ITEM_TYPES[item.type].label} · ${VIEW_LABELS[item.view]}`}
            working={working} trigger={trigger} onClose={cancel}>
            <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save() }}>
                <fieldset className="grid gap-4" disabled={working || unresolved}>
                    <TitleField value={draft.title} onChange={title => setDraft(previous => ({ ...previous, title }))} />
                    {item.view === "single"
                        ? <SingleItemPicker type={item.type} value={draft.item_id} disabled={working || unresolved}
                            onChange={item_id => setDraft(previous => ({ ...previous, item_id }))} />
                        : <ContainerFilters view={item.view} draft={draft} setDraft={setDraft} disabled={working || unresolved} />}
                </fieldset>
                {message && <p role="alert" className="text-destructive">{message}</p>}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={cancel} disabled={working}>Cancel</Button>
                    {unresolved
                        ? <Button type="button" onClick={() => save(true)} disabled={working}>Check settings</Button>
                        : <Button type="submit" disabled={working || !dirty || !desired.title}>{working ? "Saving…" : "Save"}</Button>}
                </DialogFooter>
            </form>
        </ContainerDialog>
    )
}
