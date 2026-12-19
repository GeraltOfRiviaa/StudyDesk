# Create a StudyDesk walkthrough

This tutorial shows how to add **Create a File Table** to the onboarding checklist. The walkthrough guides the user through Dashboard Edit mode, the existing container wizard, and Save. It can reuse a saved, unfiltered File Table. It records completion only after the user selects **Finish walkthrough** and StudyDesk reads back the table.

The example uses a separate checklist ID so you can practice the entire integration. You’ll add it to your local checklist as part of the exercise.

## 1. Define success before writing the steps

For Create a File Table, success means that the selected container still exists, its item type is `file`, its view is `table`, and its filters are empty. Use the same rule when choosing a reusable container and when verifying completion.

Make a short list of the expected paths.

| Starting state | Walkthrough path |
|---|---|
| An unfiltered File Table exists | Show the table and its controls, then verify the saved table. |
| A File Table is missing, or all File Tables have filters | Guide the user through creating and saving an unfiltered table. |
| A request fails or the user exits | Leave the walkthrough incomplete. The application preserves confirmed writes. The next run checks saved containers again. |

## 2. Register a permanent ID on the backend

Add `"file_table"` to the `Walkthrough` type in [backend/models/onboarding.py](../backend/models/onboarding.py). Keep the existing IDs because accounts may already have them saved.

```python
Walkthrough = Literal["note_table", "note", "file_catalog", "calendar", "quiz", "file_table"]
```

`OnboardingCompletion` validates the ID sent to `POST /auth/onboarding/complete`. `OnboardingProgress` uses the same type when reading and returning saved IDs. The existing route in [backend/routers/users.py](../backend/routers/users.py) records the ID in `users.onboarding.completed` using MongoDB's `$addToSet`, so a repeated completion leaves a single entry. Deploy the backend change before exposing the new ID in the frontend.

Adding a checklist entry also changes what counts as an entirely completed checklist. An enabled account that completed every previous entry can see the new one on a fresh workspace load. Accounts with automatic onboarding disabled can still choose it from the info button.

## 3. Add the walkthrough plan

Open [frontend/src/onboarding/walkthroughs.js](../frontend/src/onboarding/walkthroughs.js) and add this object to the end of the `walkthroughs` array. The array order is the recommended checklist order.

```js
{
    id: "file_table",

    async plan(state, signal) {
        const containers = await snapshot(signal)
        const existing = containers.find(item =>
            item.type === "file" && item.view === "table" && noFilters(item))

        return [
            ...containerSteps(state, "file", "table", existing),
            explain("fileTableReady", tile("file", "table")),
        ]
    },

    async verify(state, signal) {
        const container = await confirmedContainer(state, "file", "table", signal)
        return Boolean(container && noFilters(container))
    },
},
```

Each run gets an empty `state` object and an abort `signal`. Keep temporary IDs in `state` so they belong to the current run. Pass `signal` to reads so the manager can cancel them when the user leaves.

`snapshot(signal)` reads saved Dashboard containers through the existing API. `containerSteps()` stores a reusable container in `state["file-table"]`. When the container is missing, it builds the Edit, Add, File, Table, placement, and Save steps. The success handler stores the new container under that same key.

`tile("file", "table")` returns a function that resolves the tile selector when Driver.js enters the step. At that point, the container ID can come from either path. `confirmedContainer()` reads the saved layout again on Finish and matches the ID, type, and view. A false result leaves Finish available and shows the existing requirements message.

## 4. Add English and Czech copy

Inside `walkthroughs` in [the English onboarding catalog](../frontend/src/i18n/en/onboarding.json), add this entry.

```json
"file_table": {
  "title": "Create a File Table",
  "description": "Set up a Dashboard table for your files."
}
```

Add the same entry in [the Czech onboarding catalog](../frontend/src/i18n/cs/onboarding.json).

```json
"file_table": {
  "title": "Vytvoření tabulky souborů",
  "description": "Přidejte na nástěnku tabulku se svými soubory."
}
```

Then add `fileTableReady` under `steps` in both files.

| Catalog | Message |
|---|---|
| English | `Your File Table is ready. It displays the files you upload in the Library.` |
| Czech | `Tabulka souborů je připravená. Zobrazí soubory nahrané v knihovně.` |

The shared helper already uses translated copy for selecting File and Table and saving the layout. The manager resolves checklist labels through `onboarding:walkthroughs.<id>` and step copy through `onboarding:steps.<stepKey>`.

## 5. Choose the right step when building your own tour

The helper functions live alongside the registry in [walkthroughs.js](../frontend/src/onboarding/walkthroughs.js). Reuse them without calling Driver.js from your feature component.

| Helper | Use it when | How it advances |
|---|---|---|
| `explain(textKey, target, options)` | You want to explain a screen or show the result of earlier work. | The user selects Next, or Finish walkthrough on the final step. |
| `click(textKey, target, options)` | Clicking an existing control opens a menu, dialog, or another screen. | Driver.js observes the click. |
| `action(textKey, target, eventName, accept, options)` | The tour needs a confirmed application result, such as a saved item. | The manager receives a matching event and `accept(detail, state)` returns true. |

Use an existing `data-tour` attribute whenever possible. A string target such as `"dashboard-add"` becomes `[data-tour="dashboard-add"]`. If multiple controls share a marker, pass a function that builds a selector from the saved ID in `state`. See `tile()` and `rowFor()` for examples. If you need a new marker, add `data-tour="your-control"` to the existing shared control or its wrapper.

Use `{ modal: true }` for a target inside a shared item or Dashboard dialog so the popover sits inside the dialog's focus scope. Use `{ path: () => "/library" }` when the manager should navigate before highlighting the step. If an existing control does its own navigation, use `arrivesAt` on its click step. For example, the Quiz walkthrough allows the route returned by `formRoute("test")` when the user clicks the question builder's Take quiz button. This preserves the existing navigation and draft confirmations.

End with an explanatory step. That gives the user a distinct Finish button after the final required action.

## 6. Connect a confirmed action

The File Table example already receives `container-added` and `layout-saved` from [useDashboardEditor.js](../frontend/src/hooks/useDashboardEditor.js). The hook emits `container-added` after finding the new container in the saved Dashboard snapshot. The tour checks the returned container type and view before continuing. Finish then verifies that same container.

For a different feature, check [tourActions.js](../frontend/src/onboarding/tourActions.js) and search for existing `reportTourAction(` calls before adding a new event. For example, [NoteCreateModal.jsx](../frontend/src/components/notes/NoteCreateModal.jsx) sends `note-created` from its existing success path. A tour that creates a note can use that payload directly.

```js
action("noteTags", "note-create", "note-created", (note, state) => {
    if (!note?.id) return false
    state.note = note
    return true
}, { modal: true })
```

When adding a new event, emit it in the existing mutation's confirmed success path. Pass the smallest payload required by the tour, usually the saved item's ID and fields that identify the result. Check that the event belongs to the intended item if the tour already knows the ID. Keep validation, writes, toasts, and query invalidation in the feature's existing flow.

On Finish, use the stored ID to read the current data in `verify(state, signal)`. When several independent resources are required, read them together with `Promise.all` and check their relationship. The Quiz walkthrough shows this with a Form, its attempt history, and its Dashboard shortcut.

## 7. Trace the example from click to completion

1. The Navbar info button opens the Driver.js checklist managed by [Onboarding.jsx](../frontend/src/onboarding/Onboarding.jsx). Choosing **Create a File Table** calls `start(entry)` with the registry object.
2. The manager calls `plan(state, signal)`. For a missing table, the ordinary Dashboard button opens `CreateContainerDialog`. The user chooses File and Table and submits the wizard. `useDashboardEditor` handles the write and reports the confirmed container.
3. The manager matches the reported action to the active step, runs `accept(detail, state)`, and advances. After the layout is confirmed, the last explanation highlights the tile identified by `state["file-table"].id`.
4. The user selects Finish. The manager calls `verify(state, signal)`. On success, [onboardingApi.js](../frontend/src/api/onboardingApi.js) posts `{ walkthrough: "file_table" }` through the authenticated client. The backend returns the updated progress, and TanStack Query refreshes the checklist. If saving progress fails, the user can retry Finish.

## 8. Verify and hand off

Add `"file_table"` to the IDs covered in [localization.test.js](../frontend/tests/localization.test.js). Extend the existing onboarding API test in [test_auth_security.py](../backend/tests/test_auth_security.py) to check that the new ID is accepted, persists, and remains unique when submitted twice. Keep the invalid-ID check.

For a walkthrough that adds a new interaction, add a focused Chromium scenario in [reliabilityBrowser.test.js](../frontend/tests/reliabilityBrowser.test.js). Use the existing onboarding scenarios as examples. Configure the fixture to read back the saved resource and record the actual walkthrough ID when Finish posts progress.

| Scenario | Expected result |
|---|---|
| No compatible container | The wizard opens through the ordinary controls. Invalid or rejected saves leave the action pending. The checklist stays incomplete until Finish succeeds. |
| Compatible container or replay | The walkthrough shows the saved container and skips the wizard. A second finish leaves one completion entry. |
| Deletion or interruption | A new run checks current containers and offers the wizard if needed. Exiting preserves committed changes. |
| Both locales and narrow layout | The checklist and steps are translated. The highlighted control remains reachable when a modal or menu is open. |

Run the relevant checks from `frontend`. Set `STUDYDESK_TEST_CHROME` to a Chromium executable for the browser command and set `VITE_API_URL` for the build. Use a disposable account for any manual checks.

```text
node --test tests/localization.test.js
node --test --test-name-pattern Onboarding tests/reliabilityBrowser.test.js
npm run lint
npm run build
```

Run `python -m unittest discover -s tests -p test_auth_security.py -v` from `backend` with the project dependencies installed. Record the results and add the walkthrough to the table in [Onboarding V1](onboarding-v1.md). See the [testing reference](testing.md) for the disposable MongoDB and optimized Chromium setup.
