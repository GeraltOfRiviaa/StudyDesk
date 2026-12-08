# Item View and Edit modes

## CP1 — Shared mode controls and File viewing

### Overview

File and Note update modals open in View mode. The shared **View** switch opens Edit mode, where users can change fields, save, and delete. The title, tag badges, clickable link badges, and **Cancel** are available in both modes. File metadata and preview actions stay available while editing. CP2 covers Event viewing, CP3 covers Form viewing and statistics, and CP4 covers final integration verification and documentation.

### Files and functions

| File | Functions and responsibilities |
| --- | --- |
| [`frontend/src/components/items/shared/ItemViewModeSwitch.jsx`](../frontend/src/components/items/shared/ItemViewModeSwitch.jsx#L3) | `ItemViewModeSwitch` renders the existing switch with the Note label and styling. Note and File supply its checked state, change callback, and disabled state. |
| [`frontend/src/hooks/useItemViewMode.js`](../frontend/src/hooks/useItemViewMode.js#L3) | `useItemViewMode` starts in View. `onViewModeChange` checks whether a write blocks the switch, confirms a dirty draft, and invokes the modal's reset callback before rendering View. `canDiscardDraft` also supplies the existing navigation guards with the confirmation decision. |
| [`frontend/src/components/files/FileUpdateModal.jsx`](../frontend/src/components/files/FileUpdateModal.jsx#L77) | `FileUpdateModal` renders both modes. The existing [`FilePreview`](../frontend/src/components/files/FileUpdateModal.jsx#L29) uses the content hook for the image viewer, PDF preview, and download. [`reconcile`](../frontend/src/components/files/FileUpdateModal.jsx#L120) updates saved field defaults after a partial write and keeps outstanding edits available. |
| [`frontend/src/components/notes/NoteUpdateModal.jsx`](../frontend/src/components/notes/NoteUpdateModal.jsx#L23) | `UpdateNote` applies the shared controls to the Markdown view and existing editor. [`resetDraft`](../frontend/src/components/notes/NoteUpdateModal.jsx#L86) restores confirmed metadata and requests a link read if an earlier link write may have partially succeeded. |
| [`frontend/tests/reliabilityBrowser.test.js`](../frontend/tests/reliabilityBrowser.test.js#L4683) | The Note and File modal regression exercises both modes through the Library against a mock API. |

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
