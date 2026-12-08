# Item View and Edit modes

## CP1 — Shared mode controls and File viewing

### Overview

File and Note update modals open in View mode. The shared **View** switch opens Edit mode, where users can change fields, save, and delete. The title, tag badges, and clickable link badges are available in both modes. CP1 also showed **Cancel** in both modes. CP2 revises that footer behavior below. File metadata and preview actions stay available while editing.

### Files and functions

| File | Functions and responsibilities |
| --- | --- |
| [`frontend/src/components/items/shared/ItemViewModeSwitch.jsx`](../frontend/src/components/items/shared/ItemViewModeSwitch.jsx#L3) | `ItemViewModeSwitch` renders the existing switch with the Note label and styling. Note and File supply its checked state, change callback, and disabled state. |
| [`frontend/src/hooks/useItemViewMode.js`](../frontend/src/hooks/useItemViewMode.js#L3) | `useItemViewMode` starts in View. `onViewModeChange` checks whether a write blocks the switch, confirms a dirty draft, and invokes the modal's reset callback before rendering View. `canDiscardDraft` also supplies the existing navigation guards with the confirmation decision. |
| [`frontend/src/components/files/FileUpdateModal.jsx`](../frontend/src/components/files/FileUpdateModal.jsx#L77) | `FileUpdateModal` renders both modes. The existing [`FilePreview`](../frontend/src/components/files/FileUpdateModal.jsx#L29) uses the content hook for the image viewer, PDF preview, and download. [`reconcile`](../frontend/src/components/files/FileUpdateModal.jsx#L120) updates saved field defaults after a partial write and keeps outstanding edits available. |
| [`frontend/src/components/notes/NoteUpdateModal.jsx`](../frontend/src/components/notes/NoteUpdateModal.jsx#L23) | `UpdateNote` applies the shared controls to the Markdown view and existing editor. [`resetDraft`](../frontend/src/components/notes/NoteUpdateModal.jsx#L86) restores confirmed metadata and requests a link read if an earlier link write may have partially succeeded. |
| [`frontend/tests/reliabilityBrowser.test.js`](../frontend/tests/reliabilityBrowser.test.js#L4781) | The Note and File modal regression exercises both modes through the Library against a mock API. |

### Execution flow and recovery

1. A Library row, Dashboard item, or clickable link opens the update modal through [`ItemsModalRenderer`](../frontend/src/components/items/ItemsModalRenderer.jsx#L147). Each opening mounts a new modal, so it starts in View. The modal loads links separately from the item details. React Hook Form registers the links field before applying the response so header badges populate even while the selector is hidden.
2. The File modal keeps its [`useFileContent(file, signal)`](../frontend/src/hooks/useFileContent.js#L14) state across mode changes. The existing hook checks the PDF preview URL or loads the image, and provides download and retry actions. The metadata uses the existing formatting functions. A failed link read offers **Retry links** in either File mode, independently of the preview status.
3. Switching to Edit shows the existing fields. On the way back to View, declining confirmation keeps the current draft. Accepting discards field edits. File resets to the defaults confirmed by the last load or recovery. Note restores its latest confirmed fields and reloads links if synchronization failed after the metadata write.
4. Save and Delete continue through the existing write handlers and query refresh logic. The switch is disabled while either action runs. A successful save updates the shared data and closes the modal. A partial save keeps the editor open with its existing feedback. Close and linked-item navigation continue through the modal provider's guard.

### Configuration and verification

There are no new settings or resource limits. The existing file access routes, database relationships, and preview limits apply.

| Check | Result |
| --- | --- |
| `node --test tests/fileManagement.test.js` | 8 passed. Covers preview requests, downloads, partial writes, cancellation, and delete behavior. |
| `node --test --test-name-pattern "Note and File update modals\|Dashboard single picker searches" tests/reliabilityBrowser.test.js` | 2 passed with `STUDYDESK_TEST_CHROME` pointing to Chrome. Covers the new Library flow and the existing Dashboard Note flow, including mode switching, the two discard choices, link retry, partial saves, PDF and image actions, and deletion. It also checks keyboard switching and horizontal overflow at 320 px. The managed Windows shell's GPU-process crash blocked the initial run. The same tests passed outside that shell sandbox using temporary profiles and the local mock API. |
| `npm run lint` and `npm run build` | Both passed. Vite reported its large-chunk warning. |

### Developer visual approval

- At 320 px and desktop widths, open a Note, an image, and a PDF in light and dark themes. Check the header title and badges, switch, scrollable content, and footer in both modes.
- Check a long original filename, the full-screen image viewer, and the File link retry state for clipping, spacing, and readable contrast.

## CP2 — Event viewing and shared modal footer

### Overview

Events open in View with the saved description, dates and times, recurrence, and configured reminders. The modal displays the stored Event or series from any existing entry point. Note, File, and Event View modes close with the header **X**. The footer appears only when there are actions to display. File preview and download remain in the body. Forms will use the shared View footer in CP3.

### Files and functions

| File | Functions and responsibilities |
| --- | --- |
| [`frontend/src/components/events/EventUpdateModal.jsx`](../frontend/src/components/events/EventUpdateModal.jsx#L30) | `EventEditor` connects the shared mode switch to the Event form, link query, header, and recovery handlers. [`resetDraft`](../frontend/src/components/events/EventUpdateModal.jsx#L75) restores confirmed values and resets the time-editing anchor. |
| [`frontend/src/components/events/EventView.jsx`](../frontend/src/components/events/EventView.jsx#L5) | `EventView` formats the saved schedule using the existing date, timezone, recurrence, and reminder utilities. |
| [`frontend/src/lib/eventReminders.js`](../frontend/src/lib/eventReminders.js#L8) | `REMINDER_PRESETS` and `reminderLabel` supply the same labels to `EventView` and the controls in [`frontend/src/components/events/EventFields.jsx`](../frontend/src/components/events/EventFields.jsx#L111). |
| [`frontend/src/components/items/shared/ItemModalFooter.jsx`](../frontend/src/components/items/shared/ItemModalFooter.jsx#L6) | `ItemModalFooter` uses the caller's `viewMode` to hide the editor buttons. It renders supplied item actions and omits the footer when there is nothing to render. |
| [`frontend/src/components/notes/NoteUpdateModal.jsx`](../frontend/src/components/notes/NoteUpdateModal.jsx#L160) and [`frontend/src/components/files/FileUpdateModal.jsx`](../frontend/src/components/files/FileUpdateModal.jsx#L215) | The Note and File update modals pass their current mode to the shared footer. |

### Execution flow and recovery

1. The modal renderer loads the stored Event and mounts `EventEditor` in View. The link query registers and sets the link field's saved values while the selector is hidden. The header uses confirmed tags and links in View. A failed link read offers **Retry links** in either mode.
2. `EventView(event)` uses the saved timezone for the local calendar date and clock time. `eventEnd` adds elapsed minutes to the stored instant, so start and end can fall on different dates or on opposite sides of a daylight saving transition. The recurrence summary describes the saved rule and its inclusive local cutoff. Exclusion editing remains in Edit mode.
3. Switching to Edit mounts the form while retaining the existing save, delete, exclusion, and readback handlers. A dirty draft prompts before closing or switching to View. Accepting a mode change restores the last confirmed values, including the saved start instant. It preserves any exclusion writes that already succeeded.
4. Pending links handed off from creation appear as a notice in View and as a draft in Edit. The user can retry the links or discard them. After discard, a late link response populates saved badges only. If a write is uncertain and a readback fails, the mode switch stays disabled while the existing **Reload event** or **Reload links** action is required.

### Configuration and verification

CP2 uses the existing API, database structures, and settings. The shared footer's optional `viewMode` defaults to Edit behavior for its existing callers.

| Check | Result |
| --- | --- |
| `node --test tests/eventFields.test.js tests/eventReminders.test.js` | 21 passed. Covers validation, timezone and daylight saving calculations, recurrence, exclusions, and reminder scheduling. |
| Targeted [Chromium scenarios](../frontend/tests/reliabilityBrowser.test.js#L5180) | 7 passed. Covers Event presentation and editing, the Note and File footer changes, Calendar and reminder entry points, Library links, and the existing Form footer. Includes keyboard switching, narrow-screen overflow, draft confirmation, partial-write recovery, and pending links from creation. Chrome used temporary profiles and the local mock API outside the managed shell, following the CP1 workaround. |
| `npm run lint` and `npm run build` | Both passed. Vite reported its large-chunk warning. |

### Developer visual approval

- At 320 px and desktop widths in light and dark themes, open a point Event and a multi-day series with a long description, recurrence, and several reminders. Check text wrapping and the order and readability of the date and time rows.
- Check the header badges, switch, and **X** in both modes. In Note, File, and Event View, check that the content ends without an empty footer or border. In Edit, check footer visibility and button spacing while scrolling.

## CP3 — Form viewing, statistics, and update footers

### Overview

Forms open in View with their saved description, question count, optional time limit, and completed-attempt scores. **Take test**, **View results**, and **Edit questions** work in either mode. **Reset results** is available in Form Edit when the current history allows it. The Results page continues to show history, statistics, and attempt review. The header **X** closes all four item update modals in either mode. Creation and confirmation dialogs retain their **Cancel** actions.

### Files and functions

| File | Functions and responsibilities |
| --- | --- |
| [`frontend/src/components/forms/FormUpdateModal.jsx`](../frontend/src/components/forms/FormUpdateModal.jsx#L37) | `FormEditor` manages the View switch, edit draft, and action navigation. [`confirmResultsReset`](../frontend/src/components/forms/FormUpdateModal.jsx#L98) submits the confirmed history revision and keeps it available after an uncertain reset. |
| [`frontend/src/components/forms/FormView.jsx`](../frontend/src/components/forms/FormView.jsx#L4) | `FormView(form, history)` displays saved details and formats the complete average and latest score. |
| [`frontend/src/components/forms/FormHistoryStatus.jsx`](../frontend/src/components/forms/FormHistoryStatus.jsx#L3) | `FormHistoryStatus` gives the modal and Results page the same loading, retry, and cursor-reload states. |
| [`frontend/src/hooks/useFormResults.js`](../frontend/src/hooks/useFormResults.js#L44) | `useFormResultHistory` follows all pages under the existing account-and-form query key. [`useFormResultsReset`](../frontend/src/hooks/useFormResults.js#L99) submits the revision, locks concurrent reset requests, and refreshes the result queries. |
| [`frontend/src/pages/FormResults.jsx`](../frontend/src/pages/FormResults.jsx#L42) | `History` keeps the results table, chart, and links to attempt review. |
| [`frontend/src/components/items/shared/ItemModalFooter.jsx`](../frontend/src/components/items/shared/ItemModalFooter.jsx#L6) | `ItemModalFooter` renders edit buttons and caller-supplied actions. Note, File, Event, and Form create modals supply Cancel through `actions`. |

### Execution flow and recovery

1. The item renderer opens `FormUpdateModal`, which loads Form details and mounts `FormEditor` in View. The link query updates confirmed header badges even while the selector is hidden. Links carried over from partial creation are available in Edit, and discarding them prevents a late response from restoring the draft.
2. The history hook gathers completed attempts, checks each cursor's revision, and deduplicates rows. Once the final page succeeds, it computes the average and orders attempts by completion date and ID. The modal uses the last of those attempts for the latest score. A successful empty scan displays **Not taken yet**. Fetch or cursor failures offer recovery instead.
3. The footer opens the existing test, history, or question routes through the modal navigation guard. The guard prompts when a dirty editor is closed or an action would discard its draft. Save and Delete still use the existing metadata and link write handlers and partial-save recovery.
4. In Edit, confirming a reset submits the captured history revision. The reset lock prevents closing, mode changes, and conflicting writes while the request and refresh settle. An uncertain reset retains the original revision for retry, and a conflict reloads the history. Resetting results preserves unsaved metadata and links.
5. Test submission, result reset, and question saves that invalidate results all refresh the shared result-query prefix. This clears old histories and restarts active scans at the first page.

### Configuration and verification

CP3 reuses the existing page size, result revisions, and API routes. It introduces no settings or database changes.

| Check | Result |
| --- | --- |
| `node --test --test-concurrency=1 tests/formResults.test.js tests/formsApi.test.js tests/questionBuilder.test.js` | 21 passed. Covers score aggregation, result revisions and cursor validation, result cache refresh, and metadata or question write recovery. |
| Targeted [Chromium scenarios](../frontend/tests/reliabilityBrowser.test.js#L4252) | 9 passed. Covers empty and paginated Form statistics, refresh after completing a test or editing questions, reset conflict and retry, existing Form actions, narrow footers, and creation and confirmation Cancel buttons. Chrome ran against the local mock API with temporary profiles outside the managed shell. |
| `npm run lint` and `npm run build` | Both passed. Vite reported its large-chunk warning. |

### Developer visual approval

- At 320 px and desktop widths in light and dark themes, open Forms with empty and populated histories. Check the description wrapping, score labels, time limit, and action wrapping.
- Compare View and Edit footers for all four item types. Check that the **X** stays visible, that only available actions occupy space, and that the Form reset confirmation remains readable on a narrow screen.
