import { useTranslation } from "react-i18next"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { CalendarDays, LayoutGrid, MousePointer2, Table2, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Command, CommandInput, CommandGroup, CommandItem, CommandList } from "@/components/ui/command"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { TagSelector } from "@/components/tags/TagSelector"
import { useDebounce } from "@/hooks/useDebounce"
import { useLibrary, useLibrarySequence } from "@/hooks/useLibrary"
import { ITEM_TYPES } from "@/lib/itemTypes"
import {
    containerSettings, containerViews, MAX_CONTAINER_TEXT, MAX_FILTER_TAGS, VIEW_LABELS,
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

const creationSteps = ["dashboard:chooseWidget", "dashboard:chooseView", "dashboard:finishSetup"]
const typeChoices = ["event", "note", "file", "form"]
const viewIcons = { table: Table2, catalog: LayoutGrid, single: MousePointer2, calendar: CalendarDays }

function ChoiceCards({ options, label, value, onChange, tour }) {
    return (
        <div role="group" aria-label={label} className="mx-auto flex max-w-72 flex-wrap justify-center gap-3 sm:gap-4">
            {options.map(({ value: option, label, Icon }) => (
                <Button key={option} type="button" variant="outline" aria-pressed={option === value} data-tour={`container-${tour}-${option}`}
                    className="aspect-square h-auto w-[calc(50%-0.5rem)] flex-col gap-2 rounded-xl bg-transparent text-base
                        aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                    onClick={() => onChange(option)}>
                    <Icon aria-hidden="true" />
                    {label}
                </Button>
            ))}
        </div>
    )
}

export function CreateContainerDialog({ working, trigger, onClose, onAdd }) {
    const { t } = useTranslation()
    const [step, setStep] = useState(0)
    const [title, setTitle] = useState("")
    const [type, setType] = useState(null)
    const [view, setView] = useState(null)
    const [tags, setTags] = useState([])
    const heading = useRef(null)
    const body = useRef(null)

    useLayoutEffect(() => {
        if (body.current) body.current.scrollTop = 0
        heading.current?.focus({ preventScroll: true })
    }, [step])

    async function add(choice) {
        if (working) return
        const result = await onAdd(choice)
        if (result?.close) onClose()
    }

    function chooseType(next) {
        setType(next)
        if (!containerViews(next).includes(view)) setView(null)
        setStep(1)
    }

    function chooseView(next) {
        setView(next)
        if (next === "single") {
            // Single shortcuts use a default title because the create API requires one.
            void add({ title: t("dashboard:defaultShortcut", { type: t(`shared:${type}`) }), type, view: next })
        } else {
            setStep(2)
        }
    }

    function submit(event) {
        event.preventDefault()
        if (step !== 2 || !title.trim()) return
        // The API supplies match=any when filter tags are part of the create payload.
        void add({ title: title.trim(), type, view, ...(tags.length ? { filter_tags: tags } : {}) })
    }

    return (
        <Dialog open onOpenChange={open => { if (!open && !working) onClose() }}>
            <DialogContent showCloseButton={false} finalFocus={trigger} initialFocus={heading} data-tour="container-wizard"
                className="block overflow-hidden rounded-xl border p-0">
                <form onSubmit={submit} className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto]">
                    <DialogHeader className="relative px-4 pt-12 pb-4 text-center sm:px-6 sm:pb-6">
                        <Button type="button" variant="overlay" size="icon-sm" aria-label={t("shared:close")}
                            className="absolute top-3 right-3" onClick={onClose} disabled={working}><X aria-hidden="true" /></Button>
                        <DialogTitle ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">
                            {t(creationSteps[step])}
                        </DialogTitle>
                        <DialogDescription className="sr-only">
                            {step === 0 && t("dashboard:chooseItemHelp")}
                            {step === 1 && t("dashboard:chooseViewHelp")}
                            {step === 2 && t("dashboard:finishHelp")}
                        </DialogDescription>
                    </DialogHeader>
                    <div ref={body} className="min-w-0 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6 sm:pb-6">
                        <fieldset disabled={working} className="grid min-w-0 gap-4">
                            {step === 0 && (
                                <ChoiceCards label={t("dashboard:itemType")} value={type} tour="type"
                                    options={typeChoices.map(value => ({ value, label: t(`shared:${value}`), Icon: ITEM_TYPES[value].Icon }))}
                                    onChange={chooseType} />
                            )}
                            {step === 1 && (
                                <ChoiceCards label={t("dashboard:viewType")} value={view} onChange={chooseView} tour="view"
                                    options={containerViews(type).map(value => ({ value, label: t(VIEW_LABELS[value]), Icon: viewIcons[value] }))} />
                            )}
                            {step === 2 && (
                                <>
                                    <label className="grid gap-2 font-medium" data-tour="container-details">
                                        {t("library:title")}
                                        <span className="font-normal text-muted-foreground">{t("dashboard:nameHelp")}</span>
                                        <Input aria-label={t("dashboard:containerTitle")} required maxLength={MAX_CONTAINER_TEXT} placeholder={t("dashboard:titlePlaceholder")}
                                            value={title} onChange={event => setTitle(event.target.value)} />
                                    </label>
                                    <fieldset className="grid min-w-0 gap-2">
                                        <legend className="mb-2 font-medium">{t("shared:tags")}</legend>
                                        <p className="text-muted-foreground">{t("dashboard:tagHelp")}</p>
                                        <TagSelector allowCreate={false} disabled={working} maxTags={MAX_FILTER_TAGS}
                                            value={tags} onChange={setTags} />
                                    </fieldset>
                                </>
                            )}
                        </fieldset>
                    </div>
                    <DialogFooter className="flex-row justify-center border-t bg-muted p-3 sm:justify-center">
                        {step === 2 && (
                            <Button type="submit" disabled={working || !title.trim()}>
                                {working ? t("dashboard:adding") : t("dashboard:finish")}
                            </Button>
                        )}
                        {step === 1 && working && <span role="status" className="self-center text-muted-foreground">{t("dashboard:adding")}</span>}
                        <Button type="button" variant="ghost" onClick={step ? () => setStep(step - 1) : onClose} disabled={working}>
                            {step ? t("shared:back") : t("dashboard:exit")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

export function RemoveContainerDialog({ item, working, trigger, onClose, onRemove }) {
    const { t } = useTranslation()
    async function remove() {
        const result = await onRemove(item.id)
        if (result?.close) onClose()
    }

    return (
        <ContainerDialog title={t("dashboard:confirmRemove")} description={t("dashboard:confirmRemoveNamed", { title: item.title })}
            working={working} trigger={trigger} onClose={onClose}>
            <DialogFooter>
                <Button type="button" variant="outline" onClick={onClose} disabled={working}>{t("shared:cancel")}</Button>
                <Button type="button" variant="destructive" onClick={remove} disabled={working}>
                    {working ? t("dashboard:removing") : t("dashboard:removeContainer")}
                </Button>
            </DialogFooter>
        </ContainerDialog>
    )
}

function SingleItemPicker({ type, value, onChange, disabled }) {
    const { t } = useTranslation()
    const [search, setSearch] = useState("")
    const [picked, setPicked] = useState(null)
    const [usingKeyboard, setUsingKeyboard] = useState(false)
    const searchInput = useRef(null)
    const term = search.trim()
    const query = useDebounce(term, 300)
    const { collection, Icon } = ITEM_TYPES[type]
    const label = t(`shared:${type}`)
    // Drop the previous page sequence as soon as the search text changes.
    const sequence = useLibrarySequence(`${type}:${term}`)
    const ready = term === query
    const matches = useLibrary({ collections: [collection], q: query }, !disabled && ready, sequence.id)
    const known = picked?.id === value ? picked : matches.items.find(item => item.id === value && item.type === type)
    const selected = useLibrary({ collections: [collection], ids: value ? [value] : [] }, !!value && !known && !disabled,
        "container-selected")
    const chosen = known ?? selected.items.find(item => item.id === value && item.type === type)
    const chosenTitle = chosen?.title ?? (selected.hasData || selected.isError
        ? t("dashboard:savedItemUnavailable") : t("dashboard:loadingSelection"))
    const suggestions = ready ? matches.items.filter(item => item.type === type && item.id !== value) : []
    const loading = !disabled && (!ready || matches.fetchStatus === "fetching")
    const searchError = ready && (matches.isError || matches.hasInvalidCursor)

    function choose(item) {
        setPicked(item)
        onChange(item.id)
        setSearch("")
        setUsingKeyboard(false)
        searchInput.current?.focus({ preventScroll: true })
    }

    return (
        <fieldset className="grid min-w-0 gap-2" disabled={disabled} data-tour="single-picker">
            <legend className="mb-1.5 font-medium">{t("dashboard:item")}</legend>
            <Command shouldFilter={false} onPointerMove={() => setUsingKeyboard(false)} onBlur={() => setUsingKeyboard(false)}
                onKeyDown={event => {
                    if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) setUsingKeyboard(true)
                }}>
                <CommandInput ref={searchInput} aria-label={t("dashboard:searchItems")} placeholder={t("dashboard:searchType", { items: t(`shared:${collection}`).toLocaleLowerCase() })}
                    value={search} onValueChange={value => {
                        setSearch(value)
                        setUsingKeyboard(false)
                    }} disabled={disabled} onKeyDown={event => {
                        // Enter goes to the option list or stays in the picker.
                        if (event.key === "Enter" && (disabled || !suggestions.length)) event.preventDefault()
                    }} />
                <CommandList className="max-h-[min(11rem,32dvh)]">
                    {suggestions.length > 0 && (
                        <CommandGroup className="my-2 rounded-md border">
                            {suggestions.map(item => (
                                <CommandItem key={item.id} value={item.id} aria-label={item.title} disabled={disabled} onSelect={() => choose(item)}
                                    className={`mb-1 min-w-0 cursor-pointer rounded-sm! bg-transparent! py-2 last:mb-0
                                        ${usingKeyboard ? "data-[selected=true]:bg-accent!" : "hover:bg-accent!"}`}>
                                    <Icon aria-hidden="true" />
                                    <span className="min-w-0 flex-1 truncate" title={item.title}>{item.title}</span>
                                    <Badge variant="secondary">{label}</Badge>
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    )}
                    {loading && <p role="status" className="px-3 py-2 text-muted-foreground">{t("dashboard:searchingItems")}</p>}
                    {!loading && !searchError && ready && matches.isSuccess && !suggestions.length && !matches.nextCursor && (
                        <p className="px-3 py-2 text-muted-foreground">{t("dashboard:noMatchingItems")}</p>
                    )}
                </CommandList>
            </Command>
            {searchError && (
                <div className="flex flex-wrap items-center gap-2">
                    <p role="alert">{t("dashboard:loadItemsFailed")}</p>
                    <Button type="button" variant="outline" size="sm"
                        onClick={matches.hasInvalidCursor ? sequence.restart : matches.isFetchNextPageError
                            ? matches.fetchNextPage : matches.refetch}>{t("dashboard:retrySearch")}</Button>
                </div>
            )}
            {ready && !searchError && matches.nextCursor && (
                <Button type="button" variant="outline" size="sm" className="justify-self-start"
                    disabled={matches.fetchStatus !== "idle"} onClick={matches.fetchNextPage}>{t("dashboard:loadMoreItems")}</Button>
            )}
            {value && (
                <div className="flex min-w-0 items-center gap-1">
                    <Badge variant="outline" className="min-w-0 shrink! gap-2" title={chosenTitle}>
                        <Icon className="shrink-0" aria-hidden="true" />
                        <span className="truncate">{chosenTitle}</span>
                        <span className="shrink-0 text-muted-foreground">{label}</span>
                    </Badge>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={t("dashboard:clearItem")} onClick={() => {
                        onChange(null)
                        setPicked(null)
                        searchInput.current?.focus({ preventScroll: true })
                    }}><X aria-hidden="true" /></Button>
                </div>
            )}
        </fieldset>
    )
}

export function ContainerSettingsDialog({ item, trigger, working, onClose, onSave, onDirty }) {
    const { t } = useTranslation()
    const [base, setBase] = useState(() => containerSettings(item))
    const [itemId, setItemId] = useState(base.item_id)
    const [message, setMessage] = useState("")
    const [unresolved, setUnresolved] = useState(false)
    const dirty = itemId !== base.item_id
    useEffect(() => { onDirty(dirty || unresolved) }, [dirty, unresolved, onDirty])

    async function save(checkOnly = false) {
        if (working || (!dirty && !unresolved)) return
        const result = await onSave(item, base, { ...base, item_id: itemId }, checkOnly)
        if (!result) return
        if (result.close) {
            onClose()
            return
        }
        setUnresolved(!!result.unresolved)
        setMessage(result.message ?? "")
        if (result.saved) setBase(containerSettings(result.saved))
    }

    function cancel() {
        if (!unresolved || window.confirm(t("dashboard:closeUncertainSettings"))) {
            onClose()
        }
    }

    return (
        <ContainerDialog title={t("dashboard:settings")} description={`${t(`shared:${item.type}`)} · ${t(VIEW_LABELS[item.view])}`}
            working={working} trigger={trigger} onClose={cancel}>
            <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save() }}>
                <SingleItemPicker type={item.type} value={itemId} disabled={working || unresolved} onChange={setItemId} />
                {message && <p role="alert" className="text-destructive">{message}</p>}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={cancel} disabled={working}>{t("shared:cancel")}</Button>
                    {unresolved
                        ? <Button type="button" onClick={() => save(true)} disabled={working}>{t("dashboard:checkSettings")}</Button>
                        : <Button type="submit" disabled={working || !dirty}>{working ? t("dashboard:saving")  : t("shared:save")}</Button>}
                </DialogFooter>
            </form>
        </ContainerDialog>
    )
}
