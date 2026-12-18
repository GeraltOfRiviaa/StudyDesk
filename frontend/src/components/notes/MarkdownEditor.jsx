import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
    BlockTypeSelect, BoldItalicUnderlineToggles, CodeToggle,
    CreateLink, DiffSourceToggleWrapper, InsertCodeBlock, InsertImage, InsertTable,
    InsertThematicBreak, ListsToggle, MDXEditor, StrikeThroughSupSubToggles, UndoRedo,
    codeBlockPlugin, diffSourcePlugin, headingsPlugin, linkDialogPlugin,
    linkPlugin, listsPlugin, markdownShortcutPlugin, quotePlugin, tablePlugin, thematicBreakPlugin,
    toolbarPlugin, useCellValue, markdownProcessingError$, imagePlugin, realmPlugin, addImportVisitor$, addMdastExtension$,
    readOnly$, UnrecognizedMarkdownConstructError, useCodeBlockEditorContext, viewMode$,
} from "@mdxeditor/editor"
import "@mdxeditor/editor/style.css"
import "./markdown.css"
import { resolveMarkdownReferences, safeMarkdownLink } from "@/lib/noteMarkdown"
import { useEditorImagePreview } from "@/hooks/useEditorImagePreview"
import { useNoteImageUpload } from "@/hooks/useNoteImageUpload"
import { NoteImageDialog } from "./NoteImageDialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

const prose = "note-markdown prose prose-sm dark:prose-invert max-w-none"

function EditorToolbar({ modeRef }) {
    const { t } = useTranslation("library")
    const error = useCellValue(markdownProcessingError$)
    const mode = useCellValue(viewMode$)
    useEffect(() => { modeRef.current = mode }, [modeRef, mode])
    return (
        <>
            <DiffSourceToggleWrapper options={["rich-text", "source"]}>
                {!error && <>
                        <UndoRedo />
                        <BlockTypeSelect />
                        <BoldItalicUnderlineToggles />
                        <StrikeThroughSupSubToggles options={["Strikethrough"]} />
                        <CodeToggle />
                        <ListsToggle />
                        <CreateLink />
                        <InsertThematicBreak />
                        <InsertCodeBlock />
                        <InsertTable />
                        <InsertImage />
                </>}
            </DiffSourceToggleWrapper>
            {error && <p className="w-full text-sm text-destructive" role="status">{t("markdownParseError")}</p>}
        </>
    )
}

function NoteCodeBlock({ code, language, focusEmitter }) {
    const { t } = useTranslation("library")
    const codeField = useRef(null)
    const readOnly = useCellValue(readOnly$)
    const { setCode, setLanguage, parentEditor, lexicalNode } = useCodeBlockEditorContext()
    useEffect(() => { focusEmitter.subscribe(() => codeField.current?.focus()) }, [focusEmitter])

    return (
        <div className="space-y-2 rounded-md border bg-muted p-2" contentEditable={false}>
            <div className="flex flex-wrap gap-2">
                <Input value={language} readOnly={readOnly} aria-label={t("markdownCodeLanguage")}
                    placeholder={t("markdownCodeLanguage")} className="w-40 max-w-full"
                    onKeyDown={event => { if (event.key === "Enter") event.preventDefault() }}
                    onChange={event => {
                        if (/^[^\s`~]*$/.test(event.target.value)) setLanguage(event.target.value)
                    }} />
                <Button type="button" size="sm" variant="outline" disabled={readOnly}
                    onClick={() => parentEditor.update(() => lexicalNode.remove())}>{t("markdownCodeRemove")}</Button>
            </div>
            <Textarea ref={codeField} readOnly={readOnly} value={code} rows={3} wrap="off"
                aria-label={t("markdownCodeContent")} className="field-sizing-fixed overflow-x-auto font-mono"
                onChange={event => setCode(event.target.value)} />
        </div>
    )
}

const plugins = [
    headingsPlugin(), quotePlugin(), listsPlugin(), thematicBreakPlugin(), tablePlugin(),
    linkPlugin({ validateUrl: value => !!safeMarkdownLink(value) }), linkDialogPlugin(),
    codeBlockPlugin({ codeBlockEditorDescriptors: [{ priority: 0, match: () => true, Editor: NoteCodeBlock }] }),
    markdownShortcutPlugin(), diffSourcePlugin(),
]

const markdownCompatibility = realmPlugin({
    init(realm) {
        realm.pub(addMdastExtension$, { transforms: [resolveMarkdownReferences] })
        // The image plugin also imports HTML img tags by default. Keep those drafts in source mode.
        realm.pub(addImportVisitor$, {
            priority: 10,
            testNode: node => node.type === "html" && /^<img\b/i.test(node.value.trim()),
            visitNode() { throw new UnrecognizedMarkdownConstructError("HTML images require source mode") },
        })
    },
})

export default function MarkdownEditor({ id, value, onChange, onBlur, invalid, onImagePending }) {
    const { t } = useTranslation("library")
    const [overlay, setOverlay] = useState(null)
    const [initial] = useState(value)
    const normalized = useRef(value)
    const mode = useRef("rich-text")
    const editor = useRef(null)
    const transferring = useRef(false)
    const imagePreviewHandler = useEditorImagePreview()
    const { upload, isPending } = useNoteImageUpload()
    useEffect(() => {
        onImagePending?.(isPending)
        return () => onImagePending?.(false)
    }, [isPending, onImagePending])
    const attach = useCallback(node => {
        if (node) setOverlay(node.closest('[role="dialog"]') ?? document.body)
    }, [])

    function updateMarkdown(markdown, initialNormalization) {
        // Keep the original text until the editor reports an actual change.
        if (initialNormalization && mode.current === "rich-text") normalized.current = markdown
        else onChange(markdown === normalized.current ? initial : markdown)
    }

    async function transferImages(event, files) {
        if (!files.length) return
        event.preventDefault()
        event.stopPropagation()
        if (transferring.current || isPending) return
        if (event.type === "drop" && mode.current === "rich-text") {
            const range = document.caretRangeFromPoint?.(event.clientX, event.clientY)
            const editable = event.currentTarget.querySelector('.mdxeditor-rich-text-editor [contenteditable="true"]')
            editable?.focus({ preventScroll: true })
            if (range && editable?.contains(range.startContainer)) {
                const selection = document.getSelection()
                selection.removeAllRanges()
                selection.addRange(range)
            }
        }
        transferring.current = true
        try {
            for (const file of files) {
                const destination = editor.current
                if (!destination) break
                try {
                    const source = await upload(file)
                    // Closing or discarding can unmount the editor while file validation finishes.
                    const alt = file.name.replace(/[\r\n]/g, " ").replace(/[\\[\]]/g, "\\$&")
                    if (editor.current === destination) destination.insertMarkdown(`![${alt}](${source})`)
                } catch {
                    // Upload reports errors. A failed file should not drop the rest of the batch.
                }
            }
        } finally {
            transferring.current = false
        }
    }

    return (
        <div id={id} role="group" aria-labelledby={`${id}-label`} aria-invalid={invalid}
            ref={attach}
            aria-busy={isPending}
            onPasteCapture={event => {
                if (!event.target.closest(".mdxeditor-rich-text-editor, .mdxeditor-source-editor")) return
                const files = Array.from(event.clipboardData.files)
                if (files.length) void transferImages(event, files)
                else if (event.clipboardData.types.includes("text/html") && event.target.closest(".mdxeditor-rich-text-editor")) {
                    // Import clipboard text without parsing HTML that may contain remote image URLs.
                    event.preventDefault()
                    event.stopPropagation()
                    const plain = event.clipboardData.getData("text/plain")
                    if (plain) editor.current?.insertMarkdown(plain.replace(/[\\`*_{}[\]()#+.!<>~|]/g, "\\$&"))
                }
            }}
            onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault() }}
            onDropCapture={event => { void transferImages(event, Array.from(event.dataTransfer.files)) }}
            onSubmit={event => event.stopPropagation()}>
            {overlay && <MDXEditor
                ref={editor}
                className="study-markdown-editor"
                contentEditableClassName={prose}
                markdown={initial}
                trim={false}
                onChange={updateMarkdown}
                onBlur={onBlur}
                placeholder={t("notePlaceholder")}
                overlayContainer={overlay}
                suppressHtmlProcessing
                translation={(key, defaultValue, values) => t(`markdownEditor.${key}`, { ...values, defaultValue })}
                plugins={[
                    ...plugins,
                    imagePlugin({
                        ImageDialog: NoteImageDialog, imagePreviewHandler, imageUploadHandler: upload,
                        disableImageResize: true, disableImageSettingsButton: true,
                    }),
                    markdownCompatibility(),
                    toolbarPlugin({ toolbarContents: () => <EditorToolbar modeRef={mode} /> }),
                ]}
            />}
        </div>
    )
}
