# StudyDesk Onboarding V1

Onboarding guides users through creating their own study materials and configuring their Dashboard. Progress belongs to the account. The walkthroughs use the same editing and saving flows as the rest of StudyDesk.

New accounts see the checklist at the bottom left when the signed-in workspace loads. The Navbar info button opens it on demand, including for legacy accounts, users who skipped it, and users who completed all five walkthroughs. Closing the checklist hides it for the current workspace session. Skipping persists the opt-out. Exiting a walkthrough removes its highlights and reopens the checklist. The application keeps its existing editor drafts, confirmations, and saved changes.

The frontend pins Driver.js 1.14.0. That release exports the checklist separately from `driver()` and supports `advanceOn`, missing-anchor callbacks, and interactive targets. [Checklist API](https://driverjs.com/docs/checklists) · [Tour configuration](https://driverjs.com/docs/configuration)

Driver.js supplies the checklist, checklist rows, popovers, and tour overlay. In dark mode the overlay uses a stronger shade and the active target gets a brighter outline. Checklist hover and keyboard-focus states pair the shared accent surface with its matching foreground. The Navbar uses the shared `Button`. The skip action extends Driver's checklist using the same `buttonVariants` styles.

## Database and API

New password accounts contain `users.onboarding = { completed: [], skipped: false }`. Older accounts without this field are treated as skipped for automatic display. They can still complete walkthroughs.

| Endpoint | Body | Response |
|---|---|---|
| `GET /auth/onboarding` | None | `{ completed, skipped }` |
| `POST /auth/onboarding/complete` | `{ walkthrough }` | Updated progress |
| `POST /auth/onboarding/skip` | None | Updated progress |

`backend/models/onboarding.py` defines `Walkthrough`, `OnboardingCompletion`, and `OnboardingProgress`. Unknown IDs and extra request properties fail validation. `backend/routers/users.py` uses the existing cookie authentication dependency and scopes reads and writes to the authenticated user's BSON ID.

`register()` initializes enabled progress for password accounts. `_read_onboarding(account)` supplies the old-account defaults, including when a legacy document contains only a completed array. `_update_onboarding(user, update)` returns the updated single document. Completion uses `$addToSet` to append an ID only once. Skip uses `$set` on its own field, so concurrent requests preserve both updates. The MongoDB [schema reference](database-schema.md#users) records the optional field.

## Frontend files

| File | Responsibility |
|---|---|
| `frontend/src/Layout.jsx`, `frontend/src/components/Navbar.jsx` | Mount the account-scoped onboarding manager alongside the existing item modal provider and open the checklist from the info button. |
| `frontend/src/onboarding/Onboarding.jsx` | Fetch progress, render the Driver.js checklist, run one walkthrough, handle its lifecycle, and write progress. |
| `frontend/src/onboarding/walkthroughs.js` | Register the five plans in recommended order, choose existing resources, and verify persisted completion conditions. |
| `frontend/src/onboarding/tourActions.js` | Send successful application actions and their result details to the current walkthrough. |
| `frontend/src/api/onboardingApi.js` | Read progress and send completion or skip through the existing authenticated API client. |
| `frontend/src/onboarding/onboarding.css`, `frontend/src/i18n/{en,cs}/onboarding.json` | Apply StudyDesk theme variables, responsive bounds, reduced motion, and translated checklist and popover text. |

## Execution flow

1. The authenticated `Layout` mounts `Onboarding` inside the session-keyed `ItemModalProvider`. A TanStack Query fetches `GET /auth/onboarding` with a key containing the account ID and session version. The query cancels on session change and checks for recent progress on window focus. Driver.js `checklist()` uses the returned completed IDs to mark items and disables automatic completion for clicks on checklist items.
2. The checklist calls `start(entry)` with the selected walkthrough. Its `plan(state, signal)` reads owned resources through the existing Dashboard, Library, and item APIs. It records any reusable IDs in a run-local object and returns ordered steps. The run has its own abort signal and a single Driver.js instance.
3. Steps identify their anchors with `data-tour`. IDs from saved resources narrow the selector to the relevant tile, row, card, or calendar day. The manager navigates with React Router when a step needs another route. Driver.js waits for the anchor to render and allows the user to click and type in StudyDesk. In shared Base UI dialogs, the popover sits inside the dialog's focus scope above its form controls.
4. Explanatory steps use Next and can go Back to an explanatory step in the same context. A click step uses Driver.js `advanceOn` to open a wizard, menu, or editor. A write step listens for `reportTourAction(action, detail)` from the existing feature code. Its `accept(detail, state)` callback checks the expected IDs and writes confirmed results into the run state. The original component still handles API failures, toasts, and cache refreshes.
5. On Finish, `verify(state, signal)` reads the saved resources again. If it can confirm them, the progress mutation posts the walkthrough ID. The response updates the TanStack Query entry and triggers a background refresh. The next checklist render shows the check mark. A failed progress write leaves Finish available for retry. The manager destroys tour controls and cleans up listeners on exit, unexpected route changes, or session end.

## Walkthroughs

| ID | Successful path and prerequisites |
|---|---|
| `note_table` | Uses an unfiltered Note Table if present. Otherwise, `containerSteps()` guides Dashboard Edit, Add, Note, Table, placement, and Save. `useDashboardEditor` reports a container observed in the saved snapshot and reports a confirmed layout save or an already persisted layout with no changes to save. |
| `note` | Ensures an unfiltered Note Table. The Library opens `NoteCreateModal` for the title, editor, and tag. An existing untagged note can be edited in `NoteUpdateModal`. The last steps highlight the saved note in the table and demonstrate its search, sort, and filter controls. Finish confirms the note has a tag and the table is still available. |
| `file_catalog` | Ensures an unfiltered File Catalog and a note to link. The user selects their own file in `FileCreateModal` if a file is needed. The Library file editor shows preview and download controls, then saves any required tag and manual note link through `FileUpdateModal`. Finish checks the file, manual link, and catalog, after highlighting the matching card on the Dashboard. |
| `calendar` | Ensures an unfiltered Calendar, then opens `EventCreateModal` from its Add event control if needed. The walkthrough covers the date, time, duration, recurrence, and reminders. It can reuse a saved event or guide adding its missing reminder through `EventUpdateModal`. The user locates the date with the calendar navigation and sees the matching day highlighted. |
| `quiz` | Uses the Library form dialog if a form is needed. The question builder reports a saved nonempty question set, and `FormTest` reports a confirmed attempt. Existing valid questions and attempts can be reused. The results step targets the loaded attempt history. The walkthrough reuses a Single View assigned to the chosen form or an empty Single View, or guides creating one. It verifies the final `item_id`, questions, and attempt before saving progress. |

The planner checks saved containers and the latest Library page for each resource type it needs. It prefers compatible saved resources and walks through creation when they are missing. It reads fresh data when a walkthrough starts, so deleting a previously used resource does not invalidate completed checklist entries. Only the application actions the user chooses change their study materials. The current step and the IDs selected for that run are kept in memory.

## Maintaining walkthroughs

Follow the [walkthrough authoring tutorial](create-a-walkthrough.md) to add a File Table walkthrough from scratch.

1. Add permanent IDs to the backend `Walkthrough` type and update the frontend registry in `walkthroughs.js`. Keep existing IDs stable so saved completion still resolves.
2. Add the walkthrough title, description, and step translations to both onboarding catalogs. Use named interpolation parameters for user-created titles. The manager inserts interpolated step descriptions as text.
3. Reuse an existing `data-tour` anchor or place a stable attribute on the application control. Write actions should report successful readback or a validated successful response from their existing feature code. Keep validators and data mutations in their original hooks and API functions.
4. Verify the plan with missing and existing prerequisites. Confirm that using an action with an invalid draft or failed response leaves the step pending and that exiting preserves successfully saved work.

## Limits

- The normal Dashboard capacity, layout, item, upload, tag, and validation rules apply during onboarding. A walkthrough can be exited when an application limit prevents the next step.
- Progress syncs on fetch, mutation, and window focus. The server merges concurrent writes and there is no live push between open tabs.
- If an anchor is unavailable for 20 seconds, the manager closes the walkthrough and lets the user reopen it against current data. A large existing table or catalog may require finding an item with its normal listing search before the item is visible.

## Verification

| Check | Result |
|---|---|
| Backend regression on Python 3.12 Linux with disposable MongoDB 8 | 274 passed. Includes onboarding authorization, legacy defaults, registration, idempotency, and concurrent completion and skip requests. |
| Frontend unit and integration tests | 131 passed, including translations and confirmed file upload responses. |
| Chromium regression against optimized assets | 44 passed, including all five walkthroughs. Covers a rejected note save, progress retry, exiting after an upload and resuming it, Base UI dialog and menu interactions, a submitted quiz, and Czech dark-theme checklist geometry at 320, 768, and 1440 pixels. A final targeted run also passed progress refresh on tab refocus and an account switch during an active walkthrough. |
| ESLint and Vite production build | Passed. Vite reported its large-chunk size warning. |

The bottom-left placement and contrast update passed all five targeted Chromium walkthrough tests across two runs. The checklist test checked placement at 320, 768, and 1440 pixels, the completed row's hover colors, both overlay shades, and the dark-mode target outline. ESLint and the production build passed.

The Chromium scenarios use a fixture API. Persistence and concurrent writes were exercised against MongoDB separately. Visual approval remains with the developer. Inspect checklist placement and popover readability at mobile, tablet, and desktop widths in both themes. Include a completed checklist, a modal with a dropdown open, and an active walkthrough with reduced motion enabled.
