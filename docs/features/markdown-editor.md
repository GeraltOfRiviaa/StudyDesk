# Markdown editor and embedded images

StudyDesk stores each Note as a Markdown string of at most 10,000 Unicode code points. The creation and editing forms open in rich text mode. Use **Source mode** to edit the Markdown directly or paste source from Obsidian or another Markdown editor. Standard Markdown works in the editor and viewer. Obsidian-specific syntax such as vault embeds and note aliases remains source text.

## Formatting and views

| Area | Behavior |
| --- | --- |
| Toolbar | Undo, redo, paragraphs, headings, bold, italic, underline, strikethrough, inline code, bulleted and numbered lists, checklists, blockquotes, separators, code blocks, links, tables, images, and source mode. |
| Rich editor | MDXEditor runs heading, quote, list, separator, table, link, code block, shortcut, source, image, and toolbar plugins. Its code-block descriptor uses a plain code field and keeps the optional language and existing fence metadata. |
| Source editor | MDXEditor's CodeMirror source mode edits the same Markdown draft. A rich import error directs the user to source mode. Initial normalization keeps the original form value, so a change in bullet markers or equivalent formatting does not make the note dirty. |
| Viewer | React Markdown renders GitHub Flavored Markdown. An AST transform maps bare `u`, `code`, `sub`, and `sup` tags to formatting elements and discards all other raw HTML. Task boxes are disabled. The Dashboard Single shortcut renders inline formatting in its description. Full Note content opens in the shared modal. |
| Styling | StudyDesk theme tokens apply to the MDXEditor surface and its popup root, even if the vendor stylesheet loads later. Rich text and source text use the app foreground. The toolbar wraps and stays at the top of the modal body while the note scrolls. The modal header and footer sit outside that scroll area. Wide editable tables scroll in the Lexical wrapper, which keeps the native table grid available for aligned row menus and the full-height add-column control. |
| Translation | `MarkdownEditor` supplies MDXEditor's translation callback from the `library.markdownEditor` catalogs in `frontend/src/i18n/{en,cs}/library.json`. The same namespace supplies labels and messages for the picker, previews, toolbar, and link origins. |

| File | Role |
| --- | --- |
| `frontend/src/components/notes/NoteFields.jsx` | Lazily mounts `MarkdownEditor` for the shared `content` field. |
| `frontend/src/components/notes/MarkdownEditor.jsx` | Configures MDXEditor, handles mode changes and file transfers, and reports serialized Markdown back to the form. |
| `frontend/src/lib/noteMarkdown.js` | Resolves reference-style Markdown for rich import, validates links and managed image destinations, and limits raw formatting in the viewer. |
| `frontend/src/components/notes/MarkdownViewer.jsx` | Renders saved notes and inline summaries without an editable Lexical instance. |
| `frontend/src/components/notes/markdown.css` | Applies shared sizing and local editor theme rules. |

## Image selection, upload, and rendering

1. **Insert image** opens `NoteImageDialog` inside the Note modal. `ImageChoices` uses `libraryPageOptions` with `fetchFiles()` to search titles and advance the existing cursor. It displays PNG and JPEG rows with preview thumbnails. A page that contains only PDFs can still have later image results.
2. The picker sends a File ID to MDXEditor's `saveImage$`. A file chosen for upload or pasted or dropped into the editor first passes `getFileSelection()` in `useNoteImageUpload`. Its mutation calls `uploadFile()` with the file and a suggested title. The `POST /files/` service keeps the existing format, integrity, size, and quota checks. A successful upload is immediately a normal File item. Closing or discarding the note leaves that File in the Library.
3. MDXEditor inserts the returned destination into the draft as `![Alt text](studydesk-file:0123456789abcdef01234567)`. The destination stores a File ID and works across API origins. Save is disabled while upload is pending. The Note is written through its existing create or edit action.
4. `NoteImage` and `useEditorImagePreview` accept only this managed destination. `noteImageOptions()` calls `fetchFilePreview()` through the authenticated API client and accepts PNG and JPEG response types. Caches are scoped to the signed-in user and File ID. The viewer revokes its object URL when its image element detaches. The editor reuses object URLs within its lifetime and revokes them on cleanup.
5. The editor and viewer display unavailable images as placeholders and keep the original Markdown. External image destinations never reach the preview API. Links accept HTTP(S), email, relative paths, and anchors. Markdown parsing runs without JSX evaluation, script execution, or arbitrary HTML rendering. Sizing stays within the content width and preserves natural size and aspect ratio.

## Automatic references

| Entry point | Behavior |
| --- | --- |
| `POST /notes/` | Creates the Note and reconciles its embedded images before returning `inserted_id`. |
| `PATCH /notes/{id}` | Keeps the existing request and response shape. A content write marks the link projection for reconciliation, including when it removes the final image. |
| `GET /links/{type}/{id}` | Returns the linked item and `manual` and `automatic` booleans. Note and File reads finish pending image reconciliation for the relevant owned Notes first. |
| `POST /links/` | Adds a manual origin, reusing an existing automatic link document. A duplicate manual origin still returns `409`. |
| `DELETE /links/{id}` | Removes a manual origin and returns `deleted: 1`. An automatic-only link remains and returns `deleted: 0`. |
| `POST /bulk/links/remove` | Clears manual origins on selected endpoints. The response counts removed manual origins, including those on documents that retain an automatic origin. |

1. `create_note()` and `update_note()` acquire the existing per-account writer lock. The Note write commits Markdown and an internal `image_links_pending` ObjectId together. The marker identifies the write requiring reconciliation.
2. `embedded_file_ids(content)` in `backend/core/note_image_links.py` parses Markdown and returns a set of File ObjectIds from image tokens. The parser sees inline images, reference-style images, nested blocks, and table cells. Code text, ordinary links, raw HTML, external destinations, and malformed IDs do not contribute IDs.
3. `sync_note_image_links(database, note)` checks all referenced Files in one owner-scoped query for ready PNG or JPEG records. Foreign, missing, deleting, and unsupported Files all remain unavailable. Existing link documents are loaded using the typed note endpoint. One bulk command adds or removes automatic origins. A document survives if either origin remains. Legacy documents without flags are manual, including those stored in reverse endpoint order.
4. Acknowledged synchronization clears the marker for that exact write. When the Note write succeeds and synchronization is interrupted, the API reports `note_image_sync_interrupted`. The fully saved Markdown remains available. The next Note or File reference read retries marked work under the account lock. Replaying a partial bulk write is safe because reconciliation computes the difference from saved Markdown and current Links. The single-process write lock serializes note saves, file deletion, and recovery. Standalone MongoDB applies Note and Link writes separately.
5. `syncItemLinks()` applies only manual selections after the Note response. `LinkSelector` lets the user add a manual origin to an automatic-only link and remove the manual origin from a link with both. Link badges show each origin on the Note and File modals. `useModalWork` refreshes Library, dashboard item details, and tag queries when writes settle. Reopening an item reloads its reference list.

Deleting a Note removes its links. If cleanup is interrupted after removing links, the marker lets the next read restore image references for a Note that still exists. Deleting a File first hides it from the ready-file query, then removes all of its links and managed bytes. Notes continue to display unavailable placeholders. Bulk item deletion and account deletion use the same dependency cleanup. [Files](files.md) · [Notes](notes.md) · [Library links](library.md#tags-links-and-bulk-operations) · [Database schema](../database-schema.md#links)

## Verification

- All 272 backend tests passed across the Python 3.12 Docker and disposable MongoDB 8 suite run and its three-module follow-up. The initial production-image run passed 219 tests before three modules failed to import `seed.py`. The follow-up mounted the development module read-only and passed all 53 tests in those modules. The targeted integrity cases cover parsed images, older link document direction, multiple occurrences, separate origins, unavailable files, partial synchronization, replay, and concurrent note saves.
- The frontend test run passed 128 tests. The viewer and localization tests passed again after adding reference-style import and MDXEditor interpolation coverage. Chromium's 38 scenarios passed across the full run and targeted reruns after updating the fixtures for compiled assets and the rich editor. The focused note test covers formatted content, mode switching, a 360 px toolbar, all three upload entry points, unavailable images, and blocked remote image requests.
- Frontend lint and the production build passed. The main entry decreased from 259 kB to 224 kB gzipped compared with the pre-editor build. The lazy Markdown editor chunk is 439 kB gzipped and the viewer chunk is 23 kB, before counting shared chunks. Vite still reports its large-chunk warning.
- The responsive Chromium check confirms that an open editor updates its text, toolbar, and popup palette when the theme changes. It also checks dark source text and measures the Note dialog at 360, 800, and 1280 px and the image picker at 800 px.
- At 390 px, Chromium confirmed that scrolling a long note keeps the toolbar, modal header, and modal footer visible. The table check verifies row-menu alignment, the add-column and add-row hit areas, both insert actions, and horizontal scrolling within a wide table.
- Subjective approval remains with the maintainer. Inspect the toolbar and popovers on desktop, tablet, and a narrow phone in light and dark themes. Check large and small images, the missing-image state, and sticky modal actions with long notes, tables, and code blocks.
