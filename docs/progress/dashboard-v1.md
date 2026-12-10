# StudyDesk Dashboard V1 progress

## CP1 — Database models and validation

### Overview

CP1 defines the container document, create and patch inputs, and public response. A container stores settings, three grid rectangles, and an optional single-view item reference. Item data lives in the Library collections. The existing `containers_owner_filter_tags` index supports owner-based access and tag cleanup.

### Files

| File | Responsibility |
|---|---|
| [backend/models/container.py](../../backend/models/container.py) | Container configurations, responsive geometry, patch merging, and BSON and public representations |
| [backend/models/types.py](../../backend/models/types.py) | Shared ObjectId, tag, UTC timestamp, and match validation types |
| [backend/models/event.py](../../backend/models/event.py), [backend/core/search.py](../../backend/core/search.py) | Use the shared types through existing Event and Library interfaces |
| [backend/tests/test_containers.py](../../backend/tests/test_containers.py), [backend/tests/test_indexes.py](../../backend/tests/test_indexes.py) | Model, BSON, public projection, and startup index regressions |
| [docs/database-schema.md](../database-schema.md), [draft database validators](../design/draft-database-validators.md), [project README](../../README.md) | Database reference, draft validators, and project overview |

### Functions and execution flow

| Entry point | Caller and responsibility |
|---|---|
| [`ContainerCreate`](../../backend/models/container.py#L137) | Validates a complete create configuration, including its initial layouts. With tags and an omitted match, it defaults to `any`. |
| [`ContainerSettings.validate_configuration()`](../../backend/models/container.py#L90) | Shared validation for create settings, stored, and public models. Checks item/view compatibility, settings, and reference rules. |
| [`ResponsiveContainerLayout.validate_for_view(view)`](../../backend/models/container.py#L67) | Checks each rectangle against its breakpoint's column count and the selected view's size limits. |
| [`ContainerUpdate.apply_to(stored)`](../../backend/models/container.py#L182) | Merges supplied fields into a saved `ContainerDB`, preserves omitted breakpoints, and validates the merged result. |
| [`ContainerDB.to_mongo()`](../../backend/models/container.py#L156) and [`ContainerPublic`](../../backend/models/container.py#L143) | Convert model IDs to BSON for persistence and project saved documents or model instances to public string IDs without the owner ID. |

1. The complete create model receives all three rectangles. It checks each rectangle and the configuration. CP2 uses its full dump, including defaults, to construct the stored model.
2. An update input can supply a complete replacement rectangle for any breakpoint. `apply_to()` merges it with the saved settings and validates against the saved type and view. Omitted nullable values preserve the saved values. Explicit null clears a match or item reference where the view allows it.
3. `to_mongo()` returns a document with BSON references and UTC timestamps. `ContainerPublic.model_validate()` projects a document or model instance into the public shape.

### Configuration and errors

- The [database schema](../database-schema.md#containers) records the filter defaults and 100-tag limit. CP10.1 supersedes the earlier Dashboard geometry.
- A null `filter_match` applies no tag restriction. The value `none` matches only untagged items. CP1 added `sort=tags` to the table and catalog models. CP3 implements the ordering and cursor behavior described below.
- Invalid inputs raise Pydantic validation errors. The model's merge runs in memory and leaves the original document unchanged. CP2 is responsible for coordinating writes and validating conditions that require a database.

### Verification

- All 84 focused regressions passed on Windows with Python 3.14 and the pinned backend dependencies. They covered the 17 container model tests, Events, Library pagination, and indexes. The disposable MongoDB 8.3.7 regression confirmed the existing container index through fresh startup and restart.
- The full backend run found 221 tests. It passed 177, skipped 43 platform-gated tests, and hit one existing demo-reset test error. The test calls `clear_demo_data` without its required `client` argument. Both the call and signature are present in the baseline. The Python 3.12 Linux suite was unavailable in this environment.

### Follow-up from CP1

CP2 resolves the demo-reset test failure and adds persistence and ownership checks, as recorded below.

## CP2 — Container API and responsive layout persistence

### Overview

The authenticated `/containers` API creates, lists, reads, updates, and deletes an owner's containers. Creation generates desktop, tablet, and mobile rectangles. Layout batches support direct swaps and longer cycles on standalone MongoDB. Container deletion removes only the owned container document.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [backend/main.py](../../backend/main.py#L128), [backend/routers/containers.py](../../backend/routers/containers.py#L109) | The application mounts the router. Routes authenticate and validate requests, and write routes acquire the existing account lock before calling core functions. The router declares OpenAPI schemas and examples. |
| [backend/models/container.py](../../backend/models/container.py#L131) | `ContainerCreateRequest` validates settings before layout generation. `ContainerSettingsUpdate` is the settings-only patch. `ContainerLayoutBatch` validates IDs, rectangles, and version coverage. |
| [backend/core/containers.py](../../backend/core/containers.py#L138) | `create_container()` checks capacity and references. `save_layouts()` loads the owner's snapshot under the account lock, uses `_batch_moves()` to plan the save, and persists the steps. `_reconcile()` resolves a write whose acknowledgment was lost. |
| [backend/core/container_layout.py](../../backend/core/container_layout.py#L39) | `initial_layout()` chooses the first position for each new rectangle. `plan_breakpoint()` simulates and validates every move for one breakpoint. Neither function writes to MongoDB. |
| [backend/tests/test_container_api.py](../../backend/tests/test_container_api.py), [backend/tests/test_container_layout.py](../../backend/tests/test_container_layout.py), [backend/tests/test_file_deletion.py](../../backend/tests/test_file_deletion.py#L79) | API and planner regressions, plus the repaired demo-reset tests using a mock HTTP client. |

### Execution flow

1. `POST /containers/` validates settings and acquires the account lock. The service checks the owner's capacity and newly supplied references using the existing tag and visible-item lookups. It generates minimum-size rectangles below the saved layout at each breakpoint and looks for a gap if it reaches the grid boundary.
2. `GET /containers/` returns the public containers and a version for each breakpoint. A version hashes the ordered IDs and rectangles, so a change at one breakpoint leaves the others usable. Creation and deletion affect all three versions.
3. `PATCH /containers/layout` checks the submitted versions and validates the complete target geometry before writing. The planner uses direct moves when possible. For a cycle, it can shrink a mover to its view minimum and temporarily place blockers in clear rows. It finishes the plan for every touched breakpoint before the service issues the first write.
4. The service updates one rectangle at a time, checking its saved geometry and timestamp in the MongoDB query. Each acknowledged step leaves a valid layout. After the final step, the route returns the saved snapshot and versions.
5. A settings patch validates the merged container and writes only supplied settings. Delete uses the owner and container ID to remove one container document.

### Configuration and recovery

- The existing index and collection are used on standalone MongoDB. The limit is 30 containers per owner and 30 distinct containers per batch. A batch supplies the current version for each touched breakpoint.
- `409` reports a stale version, overlap, capacity limit, or layout that cannot be placed. Ownership and malformed input use the documented `404`, `400`, and `422` responses. If older tag cleanup leaves a tag-dependent mode with an empty tag list, reads interpret the mode as null.
- A partial `503` reports confirmed steps, their temporary or final phase, and any uncertain step. A temporary rectangle may remain saved until the desired final rectangles are resubmitted. The running API process reconciles an uncertain command under the owner lock before accepting another write. A create retry with the same settings while its original insert is pending returns the recovered ID.
- After a partial save, fetch the current snapshot and resubmit the desired final rectangles. If the retry settles a pending step and returns `409`, fetch the updated versions before resubmitting. Recovery of a write whose acknowledgment was lost is kept in memory in the existing single API process.

### Verification

- The corrected demo-reset tests passed before CP2 work. They cover a blocked file reset and a successful API-driven reset with the owner-scoped collection sweep.
- The full backend suite ran on Windows with Python 3.14 and disposable standalone MongoDB 8.3.7. It passed 193 tests and skipped 43 platform-gated tests, with zero failures. Coverage included concurrent creates, stale saves, swaps, longer cycles, and interrupted temporary writes.
- A separate planner check verified 145 deterministic permutations of full-height rectangles and checked every intermediate layout for overlap.

## CP3 — Library, event, and deletion integration

### Overview

The backend now provides tag-sorted Library pages, opt-in catalog descriptions, and filtered calendar occurrences. Single view uses existing item details and form result history, plus a next-occurrence endpoint for events. Item and tag deletions clear container references through the existing owner-scoped deletion paths.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [backend/main.py](../../backend/main.py#L80), [backend/core/search.py](../../backend/core/search.py#L113), [backend/core/pagination.py](../../backend/core/pagination.py#L61), [backend/models/types.py](../../backend/models/types.py#L177) | `get_items()` passes catalog projection and sorting to `filtered_list()`. `filtered_item_page()` uses the computed tag sort key and the shared cursor codec. |
| [backend/routers/events.py](../../backend/routers/events.py#L92), [backend/core/events.py](../../backend/core/events.py#L121), [backend/core/event_occurrences.py](../../backend/core/event_occurrences.py#L65) | The occurrences route filters candidates before expanding them. The next-occurrence route uses the same schedule engine to find the first future start for one event. |
| [backend/core/containers.py](../../backend/core/containers.py#L186), [backend/core/container_writes.py](../../backend/core/container_writes.py#L37), [backend/core/async_work.py](../../backend/core/async_work.py#L12) | `_write_settings()` remembers an uncertain patch inside the cancellation guard. `settle_pending_write()` is called under the account lock before container writes and reference deletion. |
| [backend/core/items.py](../../backend/core/items.py#L115), [backend/core/bulk.py](../../backend/core/bulk.py#L54), [backend/core/file_deletion.py](../../backend/core/file_deletion.py#L63), [backend/core/tags.py](../../backend/core/tags.py#L146), [backend/core/accounts.py](../../backend/core/accounts.py#L15) | Existing deletion entry points use the shared write barrier and cleanup operations. Note deletion translates an interrupted database operation to `503`. |
| [backend/tests/test_pagination.py](../../backend/tests/test_pagination.py), [backend/tests/test_event_api.py](../../backend/tests/test_event_api.py), [backend/tests/test_form_api.py](../../backend/tests/test_form_api.py), [backend/tests/test_container_api.py](../../backend/tests/test_container_api.py) | Cover API payloads, paging, next starts, latest completed results, deletion paths, and recovery after lost acknowledgments. |

### Execution flow

1. A table or catalog request applies the existing owner, visibility, item, and tag filters. For tag sort, MongoDB joins owned tag names and sorts on the first name, then item type and ID. Untagged rows sort last in both directions. `include_description=true` adds existing descriptions to the listing projection. The cursor continues from the same boundary for either projection.
2. The calendar route filters candidate event documents before expanding recurrence. Its cursor binds the owner, UTC window, and effective filters. Single view calls the existing form history endpoint with `limit=1` or calls `GET /events/{event_id}/next-occurrence`. The latter skips to the relevant recurrence interval and returns the first start at or after the current UTC time.
3. Before deleting, the service settles any pending create, settings patch, or layout move for the owner. A pending patch reuses the saved selector and update fields. Its original timestamp becomes obsolete when the patch applies, so a delayed copy cannot restore a removed reference.
4. Item deletion clears `item_id` on containers matching the owned type and item ID. Tag deletion filters the stored list and clears the match to null in the same container update when it removes the final tag. These changes advance the container timestamp and preserve its layout.

### Configuration and recovery

- The listing APIs reuse the existing indexes and page limits. Tag sort performs a name lookup after item filtering. Renaming a tag can change an item's position between page requests.
- The calendar retains its existing window, candidate, and expansion limits. The next-occurrence lookup can search past the calendar window and retains the per-event candidate cap.
- If an earlier container write cannot be settled, deletion returns `503` before deleting the item or tag. Pending commands are kept in the running API process. Standalone MongoDB applies each document update separately, so a later stage can fail after earlier cleanup succeeded. Retrying uses the existing owner-scoped lifecycle.
- Existing container reads normalize an older empty tag filter with an obsolete match mode. New tag deletions persist the correct null value. The demo reset remains an owner-scoped, phased development workflow.

### Verification

- The full backend suite ran on Windows with Python 3.14 and disposable standalone MongoDB 8.3.7. It passed 204 tests and skipped 43 platform-gated tests, with zero failures.
- Focused container API tests passed against disposable MongoDB. Fault injection covered settings patches interrupted both before and after the database applied them. Replaying the original guarded patch after deletion matched zero documents.
- File reference cleanup was exercised through the managed deletion and recovery service on Windows with the physical unlink mocked.

## CP4 — Read-only Dashboard and grid limits

### Overview

The authenticated home route shows the user's saved Dashboard containers. It supports initial loading, a retryable error, an empty state, and independent desktop, tablet, and mobile layouts. The four views render their saved titles in placeholder cards. Container creation, settings, dragging, resizing, and saving are scheduled for CP5. View data and interactions are scheduled for CP6–CP9.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [frontend/src/pages/Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx#L9) | `Home()` runs the container query, renders the appropriate state, and keeps dashboard scrolling inside the authenticated shell. |
| [frontend/src/hooks/useContainers.js](../../frontend/src/hooks/useContainers.js#L6), [frontend/src/api/containersApi.js](../../frontend/src/api/containersApi.js#L4) | `useContainers()` scopes the cache to the current session. `fetchContainers({ signal })` requests the snapshot through the shared cookie client and checks the response. |
| [frontend/src/lib/dashboardLayout.js](../../frontend/src/lib/dashboardLayout.js#L37), [frontend/src/components/dashboard/DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L12) | `validateDashboardSnapshot()` checks all three layouts. `DashboardGrid()` measures its width and sends a fresh list of rectangles from `dashboardGridItems()` to React Grid Layout. |
| [frontend/src/components/dashboard/DashboardContainer.jsx](../../frontend/src/components/dashboard/DashboardContainer.jsx#L4), [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css), [frontend/package.json](../../frontend/package.json) | `DashboardContainer()` dispatches to four placeholder views. `ContainerFrame()` provides a shared header, scrolling body, and optional footer. The frontend pins React Grid Layout 2.4.0. |
| [backend/models/container.py](../../backend/models/container.py#L31), [backend/core/container_layout.py](../../backend/core/container_layout.py#L39) | The current height and row limits are enforced by rectangle validation. The existing `initial_layout()` and `plan_breakpoint()` use the shared row limit for new placement and temporary moves. |
| [backend/core/container_layout_migration.py](../../backend/core/container_layout_migration.py#L126) | `migrate_layouts(collection, apply=False)` preflights every owner and reports the affected owners, containers, breakpoint layouts, and movements. Passing `apply=True` writes the planned movements. |

### Execution flow

1. The existing authenticated layout mounts `Home()`. The hook uses the user ID and session version as its query key and combines the query and session abort signals. Existing session teardown cancels and clears the query cache.
2. The API returns the user's containers and three layout versions. The validator checks recognized views, IDs, versions, dimensions, and overlap for every breakpoint before the grid renders. Retry runs the same query. A failed background refresh leaves the last validated snapshot visible unless the request returned `401`.
3. The grid observes its own width with `useContainerWidth()`. It selects the saved desktop layout at 1,024 px and above, tablet from 640 px to below 1,024 px, and mobile below 640 px. A width change switches the rectangles in memory. It issues no layout request and preserves deliberate gaps.
4. React Grid Layout positions the cards using the active breakpoint's columns, 88 px rows, and 12 px gaps. At CP4 the grid was read-only. The grid grows to its lowest card, and CSS container queries adapt the card content to each tile's rendered width. Colors use existing light and dark theme tokens.

### Configuration and errors

- The API and frontend accept up to 30 containers. CP10.1 supersedes the earlier column counts and separates the API geometry checks from visual sizing. The frontend surfaces an invalid snapshot as a retryable error and avoids passing invalid geometry to React Grid Layout.

### Offline layout migration

These are the CP4 migration instructions for that release. CP10.1 supersedes its geometry limits. Dashboard V1 reads structurally valid legacy layouts and offers repair in the editor.

Use the migration for databases containing layouts from the previous 900-unit and 27,000-row limits. From the backend environment with the intended `MONGO_URL`, run `python -m core.container_layout_migration` for a read-only preflight and counts.

1. Stop all API writers, including any running Compose Watch instance that could restart them, before applying. Run the preflight with writers stopped.
2. Run `python -m core.container_layout_migration --apply`. The tool shrinks tall rectangles in place, then moves out-of-bounds rectangles upward using the same column and width. It preserves in-bounds positions whenever there is room. If the gaps are too fragmented, it compacts only that owner's affected breakpoint in original row order.
3. The tool preflights every movement before the first write. Each write checks the owner's ID, previous rectangle coordinates, and timestamp and advances the timestamp. If a database failure interrupts the run, keep the API offline and run the dry-run again. The saved rectangles remain collision-free, and a new apply continues from the saved state.
4. Run the dry-run again and confirm it reports zero movements before starting the API with the new limits. The migration changes only affected rectangles and their container timestamps.

With the development Compose file, keep MongoDB running and use the one-off API service from the repository root.

```sh
docker compose -f docker-compose.dev.yml run --rm --no-deps --build api python -m core.container_layout_migration
docker compose -f docker-compose.dev.yml run --rm --no-deps api python -m core.container_layout_migration --apply
docker compose -f docker-compose.dev.yml run --rm --no-deps api python -m core.container_layout_migration
```

### Verification

- The backend suite ran on Windows with Python 3.14 and disposable standalone MongoDB 8.3.7. It passed 209 tests and skipped 43 platform-gated tests, with zero failures. The new tests cover the API boundaries, a three-container calendar cycle on a full grid at each breakpoint, and migration preflight and interrupted writes.
- A disposable MongoDB CLI run verified dry-run, apply, and a final dry-run with zero movements. Migration testing used disposable data only.
- The [Dashboard browser test](../../frontend/tests/reliabilityBrowser.test.js#L252) verified independent breakpoint positions, the full grid height, intentional gaps, tile-width styling, both themes, and read-only interactions. It also checked loading, retry, an empty Dashboard, and query isolation across account switches and logout. The existing account-deletion test now selects the Settings button's current `Delete` label.
- The full frontend regression suite passed all 103 tests, including 10 headless Chrome tests.
- Frontend lint and the production build passed. Vite reported a bundle-size warning for a chunk over 500 kB.

## CP5 — Dashboard editing and container settings

### Overview

CP5 introduced layout editing at all three breakpoints, direct swaps, immediate Add and Remove, and Single item selection. CP6–CP9 supplied item content. CP10.5 supersedes the original creation and settings workflows.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [frontend/src/pages/Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx#L31) | `Home()` renders the edit toolbar, opens dialogs, and warns before leaving with unsaved changes. |
| [frontend/src/components/dashboard/DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L55), [DashboardContainer.jsx](../../frontend/src/components/dashboard/DashboardContainer.jsx#L68), [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css), [frontend/src/lib/dashboardLayout.js](../../frontend/src/lib/dashboardLayout.js#L58) | `DashboardGrid()` binds pointer, touch, and keyboard controls. `planDashboardGesture()` checks ordinary moves, resizes, and both endpoints of a swap. |
| [frontend/src/lib/dashboardDraft.js](../../frontend/src/lib/dashboardDraft.js#L32), [frontend/src/hooks/useDashboardEditor.js](../../frontend/src/hooks/useDashboardEditor.js#L30) | `layoutBatch()` groups edits by container and breakpoint. `useDashboardEditor()` manages the saved baseline, mutation guard, and recovery. `rebaseDashboardDraft()` reapplies valid targets after a fresh server read. |
| [frontend/src/components/dashboard/ContainerDialogs.jsx](../../frontend/src/components/dashboard/ContainerDialogs.jsx#L51), [frontend/src/lib/dashboardSettings.js](../../frontend/src/lib/dashboardSettings.js#L38) | Create and remove dialogs send membership changes. `ContainerSettingsDialog()` holds a local draft, reuses Library controls, and sends supported fields that changed. |
| [frontend/src/api/containersApi.js](../../frontend/src/api/containersApi.js#L9), [frontend/src/hooks/useContainers.js](../../frontend/src/hooks/useContainers.js#L6) | The shared cookie client calls the existing endpoints. The query key includes the owner and session version. |
| [FilterButton.jsx](../../frontend/src/components/buttons/FilterButton.jsx), [TagSelector.jsx](../../frontend/src/components/tags/TagSelector.jsx), [libraryFilterOptions.js](../../frontend/src/lib/libraryFilterOptions.js) | Library and Dashboard share filter labels and tag selection. Dashboard settings pass the container filter limit to the picker. |
| [Library.jsx](../../frontend/src/pages/Library.jsx#L153), [accountQueries.js](../../frontend/src/lib/accountQueries.js#L1) | Library bulk deletion invalidates the session's container cache because saved references may have been cleared. |

### Execution flow

1. **Edit dashboard** copies the current server snapshot into the editor baseline. The grid renders the active breakpoint's saved rectangles overlaid with local edits. Settings and content remain separate from this geometry.
2. A drag computes the intended drop from the pointer position and the original grab offset. If exactly one other tile is in the way, the grid checks whether exchanging anchors keeps both tiles within bounds and clear of each other and stationary tiles. Each tile retains its size. The editor records both rectangles together if the swap fits. Invalid drops restore the previous draft.
3. Dashboard Save sends one versioned batch for the changed rectangles. The backend's existing layout planner can temporarily stage tiles while saving a swap. On success, the editor installs the returned snapshot in the session's cache and exits edit mode.
4. Add and Remove call the existing membership endpoints and then fetch the complete snapshot for updated layout versions. The editor keeps server-generated positions and reapplies draft rectangles that still fit. Removing a container uses only the container deletion endpoint.
5. Settings reads the current saved values before patching so it can identify a conflicting edit. The settings patch sends changed fields only, treating selected tags and their match mode as a pair. The single-view picker searches the matching item type through the Library endpoint. Its Save persists the selected ID, and Clear sends null.

### Configuration and recovery

- CP10.1 defines the grid and view limits for current pointer and keyboard changes.
- On a stale or uncertain layout save, the editor reads a fresh snapshot and keeps the desired destinations. It recognizes confirmed temporary steps and retains compatible edits. A conflicting tile stays at its saved position until the user accepts it or chooses a valid destination. If readback fails, **Check saved layout** retries the read with the draft intact.
- Cancel discards the outstanding draft. After an interrupted save, confirmed server changes can remain visible when Cancel exits. Layout writes use server version checks. Settings check for conflicting values before the patch and use the existing server contract.
- After an uncertain Add, the editor checks the saved Dashboard and uses the reported ID when available. Starting another Add requires a separate action after review. The API has no durable idempotency key. A synchronous guard prevents repeated editor submissions, and an account change aborts the previous session's requests.

### Verification

- All 39 existing container API, layout-planner, and container model tests passed against disposable standalone MongoDB.
- All 110 frontend regression tests passed, including 12 headless Chromium tests. [Dashboard editing tests](../../frontend/tests/dashboardEditing.test.js) cover anchor swaps, blocked moves, draft recovery, membership changes, and settings payloads. [Chromium tests](../../frontend/tests/reliabilityBrowser.test.js#L541) exercise mouse and touch swaps, keyboard movement, resizing, navigation guards, settings, duplicate submissions, and recovery after stale versions and interrupted saves.
- Frontend lint and the production build passed. Vite reported a chunk-size warning for a bundle over 500 kB.

## CP6 — Live Dashboard tables

### Overview

Table containers list one item type through the Library endpoint. Search, filters, and sorting share a local draft per container. The table supports internal paging, selection, the four Library bulk actions, and item creation with editable preselected filter tags.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L140), [DashboardTable.jsx](../../frontend/src/components/dashboard/DashboardTable.jsx#L31), [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css) | `DashboardGrid()` registers a display slot per table. `DashboardTable()` keeps its own query and selection and renders its controls and rows into a stable portal host. Styles adapt the columns and badges to the tile width. |
| [useDashboardListingDrafts.js](../../frontend/src/hooks/useDashboardListingDrafts.js#L6), [useDashboardEditor.js](../../frontend/src/hooks/useDashboardEditor.js#L415) | The in-container controls update the draft. The editor checks and saves it through the settings endpoint and readback flow. CP7 generalized the table draft hook for catalogs. |
| [tagLookup.js](../../frontend/src/api/tagLookup.js#L21), [dashboardSettings.js](../../frontend/src/lib/dashboardSettings.js#L33), [TagsUpdateModal.jsx](../../frontend/src/components/tags/TagsUpdateModal.jsx#L48) | Tag lookups verify ownership and availability in batches of 100. `withoutUnavailableTags()` removes confirmed unavailable IDs from filter state. Individual tag deletion refreshes saved container metadata. |
| [useLibrary.js](../../frontend/src/hooks/useLibrary.js#L18), [useLibrarySelection.js](../../frontend/src/hooks/useLibrarySelection.js#L9), [LibraryResults.jsx](../../frontend/src/components/library/LibraryResults.jsx#L48), [LibraryRow.jsx](../../frontend/src/components/library/LibraryRow.jsx#L12) | The global Library and table containers share cursor loading, typed-ID selection, and row rendering. The compact variant shows title and tags. |
| [ItemModalProvider.jsx](../../frontend/src/providers/ItemModalProvider.jsx#L27), [ItemsModalRenderer.jsx](../../frontend/src/components/items/ItemsModalRenderer.jsx#L58) | `openItem()` copies the effective tag IDs for a create opening. The renderer passes them to the Note, File, and Form create editors as editable defaults. |

### Execution flow

1. The Dashboard mounts each table by container ID. The table converts its saved settings or active draft into a single-collection Library request. The query key includes the owner, session, container, filters, and cursor revision. Each table keeps its own selection and pagination.
2. The search field updates the draft immediately. Listing requests wait 300 ms for typing to settle. Save filters reads the current draft directly. A successful Save keeps the current result view when the effective query is unchanged. Cancel restores the saved settings.
3. The settings editor checks tag IDs before a tag-changing patch. Successful lookups identify unavailable IDs, which are removed from saved draft baselines and edited values. When the last filter tag disappears, matching resets to null. A deletion that races with the patch triggers another check and leaves unrelated edits available for review.
4. The table body keeps its React state when the grid switches breakpoints. The portal host reattaches to the new tile and restores the internal scroll offset. Title and Tags headings and the footer stay above and below the scrolling area.
5. Item and bulk mutations invalidate the owner's shared Library query prefix, which includes active Dashboard tables. Confirmed deletions are removed from the initiating selection while other table views refresh.

### Configuration and recovery

- Each table requests 30 items per page. Tag sorting and cursor ordering use the server. Select all applies to loaded rows and includes newly loaded rows until the user deselects one.
- Tag display uses one badge below 360 px, up to two from 360 px, and up to three from 560 px. Overflow is shown as a count. These thresholds apply to the tile width.
- A failed tag lookup preserves the draft and prevents an unverified tag-changing Save. Search-only and sort-only patches omit tag fields. Draft tag status is refreshed after local tag deletions and when the window regains focus or reconnects. Save also verifies tags against changes from other clients.
- A failed page request keeps the loaded rows available. An invalid or repeated cursor offers a reload from page one. The existing session teardown aborts retired requests and clears private cached data.

### Verification

- Browser coverage exercises immediate Save, filter preview and Cancel, tag-deletion reconciliation, lookup failure, and a deletion racing with a settings patch. It also checks independent paging and selection, editable tag defaults, all four bulk actions, and partial deletion retries. [Chromium tests](../../frontend/tests/reliabilityBrowser.test.js#L760)
- All 114 frontend regression tests passed, including 15 headless Chromium tests. Frontend lint and the production build passed. Vite reported a chunk-size warning for a bundle over 500 kB.

## CP7 — Live Dashboard catalogs

### Overview

Catalog containers show cards for notes, files, or forms according to their saved item type. Each card shows a truncated title, an existing description when available, and tags with an overflow count. The title, filter toolbar, and centered Add item button stay visible while the cards scroll. Single and calendar content remain scheduled for CP8 and CP9.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L140), [DashboardCatalog.jsx](../../frontend/src/components/dashboard/DashboardCatalog.jsx#L13), [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css#L28) | `DashboardGrid()` keeps each listing mounted by container ID. `DashboardCatalog()` renders cards, uses the shared item modal, and applies card-width styles. |
| [useDashboardListing.js](../../frontend/src/hooks/useDashboardListing.js#L6), [useDashboardListingDrafts.js](../../frontend/src/hooks/useDashboardListingDrafts.js#L6), [ListingControls.jsx](../../frontend/src/components/dashboard/ListingControls.jsx#L6) | Tables and catalogs share query criteria, filter controls, and saved and draft settings. |
| [useLibrary.js](../../frontend/src/hooks/useLibrary.js#L18), [libraryApi.js](../../frontend/src/api/libraryApi.js#L7), [LibraryResults.jsx](../../frontend/src/components/library/LibraryResults.jsx#L48) | `useLibrary()` keeps pages in the session-scoped query. `fetchLibrary()` sends the cursor and catalog description option. `LibraryResults()` renders the cards, observes the pagination sentinel, and handles retries. |
| [useDashboardListingHost.js](../../frontend/src/hooks/useDashboardListingHost.js#L8), [ListingTagBadges.jsx](../../frontend/src/components/library/ListingTagBadges.jsx#L7) | The host reattaches the existing listing after the grid changes. The badge component uses the card width to limit the number of visible tags. |

### Execution flow

1. The Dashboard mounts `DashboardCatalog()` for a saved catalog. `useDashboardListing()` reads its current draft, maps the item type to a collection, and calls `useLibrary()`. The query key includes the owner, session, container, filters, and cursor revision.
2. The Library request includes `include_description=true` on every catalog page. The response supplies cards and the next cursor. Tag names and colors come from the existing batch lookup. An item detail request happens when the user opens a card.
3. Toolbar edits preview in the same catalog. Search waits 300 ms before requesting results. Save filters reads the latest draft directly, verifies edited tag IDs, and sends the existing settings patch. Cancel restores the saved settings.
4. As the user scrolls, the host records the first visible card by item type and ID, plus its offset from the top of the scroll area. When the tile width changes, the host restores that card and offset. It falls back to the saved pixel position when the card is unavailable. The same query retains its loaded pages.
5. Add item opens the existing creation modal with the effective filter tags as editable defaults. The item write refreshes the account's Library queries, which include active table and catalog containers.

### Configuration and recovery

- Catalogs request 30 items per page. The grid uses as many 160 px preferred columns as fit, with an 8 px gap. Cards show one tag below 184 px, up to two from 184 px, and up to three from 256 px. The badge shows the remaining tag count.
- Tag lookups remove unavailable IDs from drafts. Removing the last filter tag resets matching to null. A failed verification keeps pending edits available for retry. Cursor errors preserve loaded cards and offer a retry or reload.
- Catalog descriptions come from the existing Library projection. The checkpoint uses the existing API and database schema.

### Verification

- The catalog layout test covers independent paging, description projection on every page, optional descriptions, and 1–3 visible tags with overflow. It also checks the minimum tile size, the centered footer, both themes, item opening, editable tag defaults for all three item types, and scroll restoration across column changes and all three breakpoints. [Catalog layout test](../../frontend/tests/reliabilityBrowser.test.js#L970)
- The draft test covers independent filter previews, immediate Save, Cancel, and reconciliation of deleted tags. It confirms that creating a note refreshes both catalogs, the table, and the Library. [Draft and refresh test](../../frontend/tests/reliabilityBrowser.test.js#L1110)
- All 116 frontend regression tests passed, including 17 headless Chromium tests. Existing editing and bulk-action tests now wait for restored tile positions and enabled controls. Lint and the production build passed. Vite reported its existing chunk-size warning for a bundle over 500 kB.

## CP8 — Single-item shortcuts

### Overview

A single-view container opens one saved note, file, form, or event through the existing item modal. Settings uses the CP5 item picker. Compact tiles show the title initial and item-type icon. Expanded tiles show the full title with truncation and the available item summary. The first saved tag supplies the tile color and a contrast calculation selects black or white text. Untagged items use the active theme's card colors. Calendar content remains scheduled for CP9.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardSingle.jsx](../../frontend/src/components/dashboard/DashboardSingle.jsx) | `DashboardSingle()` measures the tile, renders the shortcut and its states, and passes the item type and ID to the modal provider. |
| [useDashboardSingle.js](../../frontend/src/hooks/useDashboardSingle.js), [useItemPreview.js](../../frontend/src/hooks/useItemPreview.js) | The first hook loads the optional score or occurrence, resolves the first tag, and rechecks the saved Dashboard when an item disappears. The second hook shares item reads with the note, file, and event editors. |
| [formsApi.js](../../frontend/src/api/formsApi.js), [useFormResults.js](../../frontend/src/hooks/useFormResults.js), [eventsApi.js](../../frontend/src/api/eventsApi.js) | `getFormSummary()` reads one form's metadata. `useLatestFormResult()` reads one completed result and shares the history refresh key. `getNextEventOccurrence()` calls the CP3 endpoint. |
| [Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx), [ContainerDialogs.jsx](../../frontend/src/components/dashboard/ContainerDialogs.jsx) | The Dashboard renders the saved item reference alongside local layout edits. Settings uses `SingleItemPicker()` to select, replace, or clear that reference. |

### Execution flow

1. A saved item ID enables an account-scoped item query. Notes, files, and events use their detail endpoints. Their editors share that cache and wait for a fresh read before initializing a draft. Forms use an exact-ID lookup with `limit=1` for the title and tags. File binaries and form questions load when their respective modals open.
2. The Dashboard resolves the first tag through the existing lookup and applies its color. A tile expands at 208 px wide and 80 px high. The expanded file uses the shared format and size helpers. Expanded forms and events also load their result or occurrence summaries.
3. Forms ask the responses endpoint for one completed result. An empty page displays **Not taken yet**. Completion and reset refresh the same account and form query family. Events display the next start in the event's saved timezone and show **No upcoming occurrence** for a successful empty response.
4. The occurrence timer hides a passed start and fetches the next one. Active expanded tiles recheck at most five minutes apart and also refresh on focus or reconnection. Collapsing the tile stops its occurrence requests.
5. Deletion refreshes the Dashboard snapshot. A missing item read also asks the server for the current snapshot. The shortcut can show **Item unavailable** while cleanup is pending. Once the server clears the reference, the tile prompts for a new selection and keeps any unsaved layout changes.

### Recovery and limitations

- Item and summary failures expose independent retry controls. Session teardown aborts pending requests. A late response for a previous selection cannot replace the current item.
- Notes display an existing description if the item response supplies one. The current note response has no description field. CP8 uses the existing API and database schema.

### Verification

- All 118 frontend regression tests passed, including 19 headless Chromium tests. Lint and the production build passed. Vite reported its existing chunk-size warning for a bundle over 500 kB.
- Chromium coverage checks all four item types and tile sizes, width-driven presentation changes, both themes, tag contrast, and keyboard opening. It also checks metadata-only file and form reads, form completion and reset, and expiry of the next event occurrence. [Single-view presentation test](../../frontend/tests/reliabilityBrowser.test.js#L1302)
- The settings and deletion test covers Save and Cancel, item replacement during a pending read, a fresh modal draft, and layout preservation after deletion. [Single-view lifecycle test](../../frontend/tests/reliabilityBrowser.test.js#L1487)
- Visual review for the maintainer. Compare the compact initials, icons, and gear spacing with the mockup. On an expanded tile, compare the title and summary spacing using a long title in both themes. [Single-view design](../design/dashboard/single-view.png)

## CP9 — Monthly event calendars

### Overview

Calendar containers display a Monday-first month in the browser's local timezone. Each container retains its month, selected date, and filter draft across layout breakpoints. Compact tiles show event dots and wider, taller tiles can show truncated titles. The day dialog lists every occurrence, including those represented by the overflow count. The centered Add event button opens the existing editor with editable filter tags and, when eligible, the selected date.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardCalendar.jsx](../../frontend/src/components/dashboard/DashboardCalendar.jsx), [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx) | `DashboardCalendar()` renders the navigation, calendar, and day dialog. `DashboardGrid()` keeps it mounted while the display slot moves between layouts. |
| [useDashboardCalendar.js](../../frontend/src/hooks/useDashboardCalendar.js), [dashboardCalendar.js](../../frontend/src/lib/dashboardCalendar.js) | The hook scopes the query to the session, month, timezone, and filters. `calendarMonth()` calculates the UTC bounds of local days. `groupCalendarOccurrences()` places server results on the days they overlap. |
| [occurrencePages.js](../../frontend/src/lib/occurrencePages.js), [eventsApi.js](../../frontend/src/api/eventsApi.js) | `loadOccurrenceWindows()` reads cursor pages, applies the request limit, and splits dense ranges. The fetch client passes the calendar tag filters with each page. Reminders use the same traversal with their existing start-only rule. |
| [dashboardSettings.js](../../frontend/src/lib/dashboardSettings.js), [accountQueries.js](../../frontend/src/lib/accountQueries.js), [EventCreateModal.jsx](../../frontend/src/components/events/EventCreateModal.jsx) | The calendar shares settings drafts and mutation refreshes with other views. The create modal accepts editable tag and date defaults. |

### Execution flow

1. Month or filter changes calculate a new query key. The frontend converts the month’s local start and end to UTC and requests occurrences. The backend applies filters, recurrence rules, and exclusions.
2. The loader follows each cursor in order and publishes a complete result. Density errors can split a window at a local day boundary. Each child window starts at its first page, and duplicate occurrences are identified by event ID and UTC start.
3. The calendar groups duration events on intersecting days and point events on their local start date. A duration ending at midnight occupies the preceding day. The day dialog opens an existing event through the shared modal; the footer opens the existing create form.
4. Toolbar and Settings changes use the same draft. Save uses the container settings endpoint and Cancel restores the saved filters. Deleting the last filter tag resets matching to `null`.
5. A mutation cancels any in-flight calendar load before refreshing Library queries. This refresh also updates relevant single-view tiles. Query and session cancellation discard responses for views or accounts that are no longer active.

### Configuration and recovery

- Each month load permits **100 occurrence requests**, including failed requests and all child-window pages. A completed 100th request can publish the month. When another request would be needed, the calendar shows an error and Retry starts a fresh load. Partial results are discarded.
- The calendar shows titles when its scroll area is at least 560 px wide and each week has at least 56 px of height. Days have a 34 px minimum height, so all six weeks remain reachable by scrolling. If a local day still exceeds the server's occurrence limits, the user can retry or narrow the filters.
- The calendar uses the existing API and database schema. Events retain their own recurrence timezone on the server. Calendar dates and displayed times use the browser’s local timezone.

### Verification

- All 127 frontend regression tests passed, including 21 headless Chromium tests. Lint and the production build passed. Vite reported its existing chunk-size warning for a bundle over 500 kB.
- Unit coverage checks 4–6 week months, year boundaries, DST, overlap and midnight rules, cursor errors, and aborts. It also checks that split windows share the 100-request budget and that a mutation restarts a pending calendar read. [Calendar tests](../../frontend/tests/dashboardCalendar.test.js)
- Chromium coverage checks independent calendars, paging, filter Save and Cancel, deleted tags, display modes, themes, day-dialog focus, creation defaults, and refresh after event edits. The request-limit test verifies the error, absence of partial results, and Retry from the first page. [Calendar interaction test](../../frontend/tests/reliabilityBrowser.test.js#L1568) [Request-limit test](../../frontend/tests/reliabilityBrowser.test.js#L1822)
- Visual review for the maintainer. Compare the minimum tile and an expanded six-week month against the mockup in both themes, including the current-week highlight, overflow count, and centered footer. [Calendar design](../design/dashboard/calendar-view.png)

## CP10 — Responsive polish and regression verification

### Overview

At 320 px in edit mode, the table's resize handle intercepted the right edge of Save filters. Chromium also showed that DayPicker hid the calendar's weekday headers from assistive technology. A 30-container fixture found that crossing a breakpoint triggered a second request for the same event shortcut summary. CP10 fixes these cases and gives event markers a visible outline when a tag color matches the calendar surface.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardTable.jsx](../../frontend/src/components/dashboard/DashboardTable.jsx#L16), [DashboardCatalog.jsx](../../frontend/src/components/dashboard/DashboardCatalog.jsx#L49), [ListingControls.jsx](../../frontend/src/components/dashboard/ListingControls.jsx#L21) | The listing views mount `ListingDraftActions()` in a footer. The shared controls use the available footer width to choose text or icon labels. |
| [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css#L66), [DashboardSingle.jsx](../../frontend/src/components/dashboard/DashboardSingle.jsx#L115) | Edit-mode spacing reserves the resize hit area and moves single-view summary Retry clear of it. Equal footer padding keeps Add centered. |
| [DashboardCalendar.jsx](../../frontend/src/components/dashboard/DashboardCalendar.jsx#L78) | `EventDot()` uses the surrounding text color for its outline. `CalendarWeekdays()` exposes the DayPicker column headings. The calendar uses the shared listing footer. |
| [useDashboardSingle.js](../../frontend/src/hooks/useDashboardSingle.js#L22) | `useNextOccurrence()` shares the current result across shortcut remounts until its existing refresh delay marks it stale. |
| [reliabilityBrowser.test.js](../../frontend/tests/reliabilityBrowser.test.js#L553) | The 30-container regression checks layout gestures, shared request counts, and mobile Save filters. The calendar regression checks the accessible weekday headings. |

### Execution flow

1. **Edit dashboard** enables the grid's 40 px resize handle. CSS reserves that space at both ends of each listing footer. When the footer's content width drops below 254 px, `ListingDraftActions()` renders icons and keeps the button names available to assistive technology. Save still sends the current filter draft through the existing settings flow. Failed saves retain the existing retry and reconciliation behavior.
2. The calendar supplies `CalendarWeekdays()` to DayPicker. The layout keeps the short weekday text on compact tiles and exposes the full weekday names in the accessibility tree. Event dots retain their tag fill and use the day text color for their outline. Today keeps its primary background on hover.
3. If a breakpoint remounts an expanded event shortcut, `useNextOccurrence()` can reuse the most recent response through TanStack Query. The existing expiry checks, interval, focus and reconnect refresh, session abort, and mutation invalidation still apply. Compact shortcuts disable the summary query.

### Verification

- Compared all four views with the supplied designs. A Chromium layout probe sampled 320, 760, and 1200 px in both themes and found no sampled controls crossing tile edges. The browser suite covers scroll restoration, fixed controls, tag counts, loading and retry states, keyboard and touch gestures, and item editor interactions.
- The 30-container fixture used eight tables, eight catalogs, seven single shortcuts, and seven calendars. It made one Dashboard read, 16 independent listing reads, one shared event detail read, one shared next-occurrence read, and one shared calendar month read. Dragging, resizing, and crossing breakpoints added zero requests for those data sets. One filter edit requested only the affected listing, and tapping Save at its right edge persisted the draft.
- In the headless development fixture, React Profiler counted 29 app commits through initial load and 18 more during the edit, drag, resize, and breakpoint sequence. Chromium measured seven main-thread long tasks during that profiled sequence, with a maximum of 348 ms. A separate timing sample reached 501 ms. Production timing on physical devices remains unverified. Code inspection confirmed the existing observer disconnects, timer cleanup, and combined query and session abort signals.
- Vite's size warning comes from the shared entry chunk at 1,121.44 kB minified and 350.11 kB gzip. The manifest shows that Dashboard calendar code already loads on demand. Its chunk is 12.92 kB minified and 4.99 kB gzip. The chart and event-editor chunks also have existing lazy boundaries. CP10 keeps the current chunking and warning threshold.
- All 128 frontend regressions passed, including 22 headless Chromium cases. No tests were skipped. Frontend lint, the production build, and the Git whitespace check passed. The browser suite uses a local mock API.

## CP10.1 — Responsive grid, geometry validation, and layout recovery

### Overview

Dashboard uses 12 desktop, 6 tablet, and 2 mobile columns. Each breakpoint keeps its own positions and intentional gaps. The frontend applies visual constraints and previews repairs. The API accepts structurally valid rectangles and checks versions and collisions before writing. This checkpoint uses the existing MongoDB document shape and requires no migration.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx#L34), [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L137) | `Home()` measures the grid and displays the preview and warnings. `DashboardGrid()` passes pointer, touch, and keyboard gestures through the shared geometry checks. `UnplacedDashboardTile()` lets users enter a position or remove a tile when no placement fits. |
| [dashboardLayout.js](../../frontend/src/lib/dashboardLayout.js#L181) | `previewDashboardLayout()` preserves valid rectangles and proposes repairs. `initialDashboardLayout()` places new tiles against saved and draft rectangles. `planDashboardGesture()` checks positions, resizing, and both sides of swaps. |
| [useDashboardEditor.js](../../frontend/src/hooks/useDashboardEditor.js#L34) | `save()` submits manual edits and repairs for reviewed breakpoints. `membership()` generates all three initial rectangles and sends the current version tokens. `reviewLayout()` reads back stale or interrupted saves and rebases the draft. |
| [container.py](../../backend/models/container.py#L32), [containers.py](../../backend/core/containers.py#L138), [container_layout.py](../../backend/core/container_layout.py#L54) | `ContainerLayout` validates numerical bounds. `create_container()` checks the three version tokens, owner references, capacity, and collisions. `plan_breakpoint()` prepares collision-free steps for a layout batch. |

### Execution flow

1. The Dashboard reads the owner's containers and per-breakpoint version tokens. The frontend checks structural bounds before deriving the preview for the measured grid. Automatic placement compares the nearest positions and sizes inside free gaps between occupied row intervals. At most 78 horizontal spans are examined per desktop tile, with at most four candidate heights in each gap.
2. Edit dashboard records the measured width of each breakpoint visited in that session. Gestures update the draft. Save combines manual edits with the displayed repairs and sends the relevant base tokens. Cancel discards the draft, and viewport changes only recompute the preview.
3. Add generates initial positions in all three layouts, using actual widths where available and reference widths otherwise. The create endpoint checks those rectangles against the owner's saved layouts while holding the existing account write lock. It returns the created container, then the editor refreshes the snapshot and reapplies pending edits.
4. The backend preflights a layout batch and may stage cycle participants through collision-free 1 × 1 rectangles. If a save becomes stale or is interrupted, the editor compares the saved rectangles with the submitted batch, keeps manual edits available for review, and regenerates suggestions from the persisted geometry.

### Configuration and recovery

- The grid uses 88 px rows and 12 px gaps. Measured widths of 640 and 1,024 px start tablet and desktop layouts. Unmeasured mobile creation uses a 288 px reference width.
- Table starts at 272 × 240 px with a 2:1 aspect cap. Catalog starts at 248 × 240 px and Calendar at 280 × 360 px. Within a breakpoint, saved rectangles and position-only moves allow a 12 px minimum-width tolerance and a Table ratio up to 2.1:1. Single tiles are always compact at 1 × 1. Larger Single tiles use a 340 px nominal cap on desktop and tablet and 420 px on mobile, with 16 px tolerance for existing positions. The mobile cap leaves room for expanded two-column tiles on common phone widths. Single tiles use at most two rows and 3/3/2 columns.
- Frontend editing allows 100 rows per tile and 3,000 rows per layout. The backend accepts strict integer rectangles with height up to 900 and edges up to 27,000. Unplaced tiles stay available in the recovery list while other tiles remain usable. CP10.4 and CP10.6 cover the visual redesigns.

### Verification

- All 41 container backend tests passed against an isolated MongoDB on port 27179. Coverage includes the new create contract, ownership, strict geometry, stale versions, collisions, swaps, interrupted saves, and historical recovery. The broader backend run passed 207 tests and skipped 43 platform-dependent file tests on Windows.
- All 17 Dashboard unit tests and all 15 Dashboard Chromium regressions passed in the final targeted runs. Chromium used the local mock API. It covered width tolerance with no background writes, reviewed-breakpoint Save, the 30-container recovery path, stale creates, compact shortcuts, and usable calendar controls. An earlier broad frontend run passed 129 of 133 tests. Its four Dashboard failures were addressed and passed in the final targeted run.
- Frontend lint, the production build, and the Git whitespace check passed. The build reported Vite's existing warning for an entry bundle over 500 kB.


## CP10.2 — Floating controls, placement previews, and Dashboard scrolling

### Overview

Dashboard has a bottom-left editing dock and a full-height native scroll area. Drag and resize previews use the same CP10.1 placement rules as the existing editor. The dock retains the Add, Cancel, and Save flows. The application's shared toasts report completed actions and retryable failures.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx#L34) | `Home()` renders the scroll area and dock. `beginEditing()` calls the editor and moves focus into the dock. The transparent dock keeps actionable recovery controls in reach. |
| [useDashboardEditor.js](../../frontend/src/hooks/useDashboardEditor.js#L83), [ContainerDialogs.jsx](../../frontend/src/components/dashboard/ContainerDialogs.jsx#L51) | `notify()` publishes action results to the shared toast manager and suppresses identical active notifications. Dialogs retain editable fields and any instructions needed to verify or review a draft. |
| [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L104) | `captureGesture()` records the original geometry and pointer. `intendedPlacement()` evaluates the snapped request. `updatePreview()` shows the result, and `commitPlacement()` sends a valid plan to the editor's draft. |
| [Layout.jsx](../../frontend/src/Layout.jsx), [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css#L138) | The application shell exposes its existing inset. Dashboard uses it for the full-width scroll area, matched content padding, and sticky dock. The CSS also styles native and custom previews with theme tokens. |

### Execution flow

1. The Dashboard starts immediately below the app header and scrolls to the viewport bottom. Stable gutters reserve equal space along both edges. The dock stays in the scroll area's flow, so its height and inset leave enough room for the last tile. A resize observer updates scroll padding as the controls or recovery messages change height.
2. A drag grip or southeast resize handle captures the pointer and the original tile rectangle. The editor snaps the pointer's requested position or size and checks it against the current grid. If the Dashboard scrolls during a gesture, the preview is recalculated from the last pointer position and the new grid bounds.
3. For an accepted destination that matches React Grid Layout's placeholder, CSS styles the native placeholder. A blocked request shows a dashed outline over the requested footprint. A swap shows both final footprints using the two tiles' original sizes.
4. Release validates the final request and updates the local draft if it is valid. Invalid release, Escape, cancellation, and window blur clear the preview and restore the original geometry where needed. Save uses the existing versioned layout flow, with result toasts emitted after the save or readback. The dock displays persistent feedback only for a pending check or conflict that needs action.

### Configuration and scope

- Normal mode uses a 32 px icon button. The transparent control group keeps the existing shadcn button variants, positions, and spacing. Narrow Dashboard viewports reserve clearance above the dock for the shared toast viewport.
- The full-height scroll area lets tiles pass behind the dock while scrolling. End space and scroll padding make the last tile's controls reachable. Table and catalog containers retain their own scroll areas.
- CP10.2 uses the existing layout sizing rules, database structure, and API contract.

### Verification

- All 12 Dashboard layout and editor unit tests passed. The focused Chromium run passed all 18 Dashboard and shared navigation checks against the local mock API. The final rerun of four dock and gesture cases passed after adding both-theme geometry checks, collision footprints, and scrolling during a gesture.
- Chromium measured the dock and scrollbar at 320, 760, and 1,250 px. It checked stable gutters, keyboard focus, last-tile clearance, and independent table and catalog scrolling. Gesture coverage includes native and custom previews, mouse and touch swaps and resizing, invalid aspect ratios and collisions, cancellation, and interrupted-save recovery.
- Frontend lint, the production build, and the Git whitespace check passed. Vite reported its existing bundle-size warning.

- Final corrections passed five focused Chromium cases across the initial run and a two-case rerun after fixing the toast test selector. Coverage includes single notifications for saved layouts, Add, Remove, and settings, retained recovery actions, mobile toast clearance, and transparent controls in both modes. Lint and the production build passed. Vite reported the existing bundle-size warning.

### Manual visual review

- At mobile, tablet, and desktop widths in both themes, inspect the transparent pencil and editing controls at the top and bottom of a long Dashboard. Trigger a toast on a narrow screen and check that all dock buttons remain reachable.
- Check that the valid, invalid, and swap previews read clearly over tile content and remain easy to distinguish while scrolling. Subjective visual approval is pending.

## CP10.3 — Library column sorting

### Overview

The Library Items table uses the Dashboard sort buttons for Title, Tags, Created at, and Updated at. All four fields are also available in the Filters menu. The default remains Updated at, descending. Created at appears from the medium breakpoint and Updated at from the large breakpoint, matching their row cells. The main Library uses the existing item endpoint and page size of 30 for every sort.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [SortHeading.jsx](../../frontend/src/components/library/SortHeading.jsx#L4), [DashboardTable.jsx](../../frontend/src/components/dashboard/DashboardTable.jsx#L42), [Library.jsx](../../frontend/src/pages/Library.jsx#L170) | `SortHeading()` displays the shared direction indicator and calls the parent with the next sort field and order. The Dashboard applies those values to its draft and the Library applies them to its URL. |
| [useLibraryFilters.js](../../frontend/src/hooks/useLibraryFilters.js#L3), [FilterButton.jsx](../../frontend/src/components/buttons/FilterButton.jsx#L96) | `setSort()` writes the header's field and order in one navigation. The menu reads the same URL state and updates the field and order independently. |
| [LibraryResults.jsx](../../frontend/src/components/library/LibraryResults.jsx#L48), [LibraryRow.jsx](../../frontend/src/components/library/LibraryRow.jsx#L11) | The item table exposes a row group, rows, and cells so the sortable column headers have table context for assistive technology. |

### Execution flow

1. A header click selects ascending on a different field or reverses the active direction. `setSort(field, order)` copies the URL parameters, updates the two sort values, and preserves search and filters. The new URL state updates the header arrows and both menu radio groups.
2. The sort change gives `useLibrarySequence()` a new view key and clears selection and select-all carryover. The results remount at the top. `useLibrary()` starts at a null cursor, and `fetchLibrary()` sends the new field and order to the existing endpoint. Later pages use the cursor returned for that sort. The existing retry and invalid-cursor recovery continue to apply. [useLibrary.js](../../frontend/src/hooks/useLibrary.js#L6) [libraryApi.js](../../frontend/src/api/libraryApi.js#L7)
3. If the user switches to Tags browsing while the URL has `sort=tags`, the tag list uses Updated at with the current direction. The item sort stays in the URL so switching back restores it. [Library.jsx](../../frontend/src/pages/Library.jsx#L65)

### Verification

- All five targeted Library pagination tests passed. They cover cursor restarts on sort and filter changes, cursor recovery, and retry behavior. [libraryPagination.test.js](../../frontend/tests/libraryPagination.test.js#L42)
- The CP10.3 Chromium test passed on rerun after correcting the simulated Enter key event. It covered a direct tag-sort URL, both header toggles, menu changes in both directions, filter preservation, scroll and selection reset, cursor paging in both tag sort directions, and Tags browsing. Five related Chromium cases also passed, covering Dashboard table sorting, paging and bulk actions, catalog filter drafts, and Library Event filtering, linking, and bulk deletion. Chromium used the local mock API in all six cases. [reliabilityBrowser.test.js](../../frontend/tests/reliabilityBrowser.test.js#L261)
- Frontend lint, the production build, and the Git whitespace check passed. The build reported Vite's existing bundle-size warning.
- After adding the date headers, the updated Library sorting test and the Dashboard table sorting regression both passed in Chromium. The Library test covers both date directions, the active header and menu values, paging and selection reset on a date sort, and visibility at 400, 800, and 1,100 px. Lint and the production build passed with the same build warning. [Date sorting checks](../../frontend/tests/reliabilityBrowser.test.js#L400)

### Manual visual review

- At narrow, medium, and desktop widths in both themes, inspect header and date-cell alignment, keyboard focus, and the inactive, ascending, and descending arrows. Check that the Filters menu's selected field and direction are both easy to identify. Subjective visual approval is pending.

## CP10.4 — Calendar appearance and navigation

### Overview

Dashboard calendar tiles use a themed month selector and searchable year picker. Seven equal columns fill the calendar body, and six reserved rows grow with the available height. The calendar surrounds the current week with one continuous highlight and keeps today in the primary color. Day cells show colored dots, and the day dialog lists the event titles.

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardCalendar.jsx](../../frontend/src/components/dashboard/DashboardCalendar.jsx#L221) | `DashboardCalendar()` owns the visible month, day selection, and preview limit. `CalendarNavigation()` calls `changeMonth()`, and `CalendarYearPicker()` supplies the selected year. `CalendarWeek()` marks the current row and `CalendarDayButton()` renders the previews. |
| [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx#L245) | `DashboardGrid()` supplies the active breakpoint to the mounted calendar for responsive month labels. |
| [select.jsx](../../frontend/src/components/ui/select.jsx#L9), [dashboardCalendar.css](../../frontend/src/components/dashboard/dashboardCalendar.css#L1) | The shadcn Select wrappers style the existing Base UI primitives. Calendar CSS sizes the body and its week rows with the same geometry for loading, results, and errors. |
| [reliabilityBrowser.test.js](../../frontend/tests/reliabilityBrowser.test.js#L2260) | The calendar regressions use the rendered selectors and local mock API to verify navigation, measurements, and event interactions. |

### Execution flow

1. Month or year selection calls `changeMonth(value)` with the first day of the chosen month. The component clears the old day selection and passes the new month, current timezone, and filter draft to the existing occurrence query.
2. DayPicker renders six weeks with outside dates hidden. `CalendarWeek()` marks the row intersecting the current local Monday–Sunday week. CSS paints the rounded highlight inside the existing day cells so the table keeps the same column boundaries for every week. `CalendarDayButton()` reads the fetched occurrences for its date, renders dots up to the preview limit, and lists remaining occurrences as `+X`. Each dot uses the event’s first tag color when available.
3. Clicking a day or its overflow opens `CalendarDayDialog()` with the full list. Closing returns focus to the day when possible and otherwise to the month trigger. Choosing an occurrence opens the shared event editor after the day dialog closes. The footer opens the existing creation form.
4. Loading and empty messages share a fixed-height line. A query error uses the same body footprint and offers Retry. The toolbar and footer stay outside the scroll area so controls remain reachable when the grid needs to scroll.

### Configuration

- Month labels are localized, with abbreviations at the mobile Dashboard breakpoint. The year picker offers 21 nearby years and accepts exact searches from 1 to 9999.
- Calendar content widths below 440 px show up to one dot per day. From 440 px, the limit is two, and from 720 px, it is three. At the same widths `CalendarWeekday()` shows one letter, three letters, and full names. DayPicker supplies full accessible column names at every width.
- Day buttons have a 40 px minimum height. The calendar uses 1 px horizontal cell padding when the scroll body content is at most 320 px wide. CP10.1 continues to govern tile sizing and placement.

### Verification

- All five calendar unit tests passed. All five targeted Chrome regressions passed against the local mock API, with zero skips. They covered themed selectors by pointer and keyboard, the year bounds, Previous, Next and Today, month label breakpoints, the mobile overflow count, event and filter interactions, and Retry.
- The browser measured the same grid footprint and scrollbar state across four-, five-, and six-week months and delayed responses. It verified that the last date could be scrolled into view on mobile and that the 320 px Dashboard retained its minimum day button width after reducing horizontal cell padding. [Calendar layout regression](../../frontend/tests/reliabilityBrowser.test.js#L2562)
- Frontend lint, the production build, and the Git whitespace check passed. Vite reported its existing bundle-size warning.
- The layout correction passed five targeted Chrome regressions across the focused runs. At 320, 1,100, and 1,260 px viewport widths, the layout test checked seven equal columns filling the scroll body, aligned headings and day buttons in all six rows, the current-week background, and full accessible weekday names in all three label modes. Lint, the production build, and the Git whitespace check passed after the correction. Vite reported the same bundle-size warning. [Column measurements](../../frontend/tests/reliabilityBrowser.test.js#L2606)
- Three targeted Chrome regressions passed for the dot-only previews. They checked the one-, two-, and three-dot limits, overflow counts, title-free cells, and the full event list in the day dialog. The navigation regression passed on rerun after waiting for the January selection before changing to year 1. Lint, the production build, and the Git whitespace check passed. Vite reported the same bundle-size warning. [Dot and overflow checks](../../frontend/tests/reliabilityBrowser.test.js#L2395)

### Manual visual review

- In both themes, inspect a narrow, medium, and wide calendar. Check the weekday abbreviations, the alignment of cells beneath them, and the continuous week outline where the current week crosses a month boundary. Also inspect today’s color, the selector menus, dot spacing, and overflow text on busy dates.
- For short and tall six-week tiles, check loading, empty, and retry states with the toolbar and footer visible. Subjective visual approval is pending.

## CP10.5 — Container creation and settings

### Overview

The Dashboard adds Table, Catalog, and Calendar containers through three steps based on the mobile design. Those views have inline title editing and their own filter controls. Single shortcuts use two creation steps, and the outline settings gear opens a searchable item picker. [Creation reference](../design/dashboard/adding-contianer-flow.png)

### Files and entry points

| File | Important functions and callers |
|---|---|
| [Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx#L33) | `Home()` opens the wizard from Add container and calls the editor from dock Save, Cancel, and Check saved title. |
| [ContainerDialogs.jsx](../../frontend/src/components/dashboard/ContainerDialogs.jsx#L50) | `CreateContainerDialog()` holds the wizard choices and submits the completed form. `ContainerSettingsDialog()` uses `SingleItemPicker()` to edit the selected ID. |
| [DashboardContainer.jsx](../../frontend/src/components/dashboard/DashboardContainer.jsx#L8), [DashboardGrid.jsx](../../frontend/src/components/dashboard/DashboardGrid.jsx), [DashboardSingle.jsx](../../frontend/src/components/dashboard/DashboardSingle.jsx#L37) | The grid passes title drafts to `ContainerTitleInput()` for Table, Catalog, and Calendar. The Single tile shows its move and remove controls while editing the layout. |
| [useDashboardEditor.js](../../frontend/src/hooks/useDashboardEditor.js#L234) | `save()` validates the edit session. `saveTitles()` and `reviewTitle()` reuse `updateSettings()` for writes and readback. `membership()` still handles immediate Add. |

### Execution flow

1. **Add container** opens the compatible view choices as soon as the user selects an item type. Selecting Table, Catalog, or Calendar opens the title and tags step. **Finish** sends those settings, and selecting Single sends its settings immediately with a default such as `File shortcut`. Both paths use the editor to compute and validate the three initial layouts, send the existing create request, and refresh the Dashboard snapshot.
2. **Edit dashboard** displays title inputs for Table, Catalog, and Calendar. Typing updates the draft for that ID, so a change of breakpoint keeps the text. Dock **Save** sends title-only patches in sequence and then submits a layout batch when needed. Dock **Cancel** discards outstanding title and layout edits. Filter previews and their tile-level Save and Cancel stay independent of the dock.
3. **Single settings** uses a debounced Library query scoped to the container type. A separate ID lookup can supply the selected badge when search results omit it. Choosing or clearing the badge edits the local draft. **Save** sends the selected ID or explicit null and refreshes the saved container metadata. **Cancel** discards the selection draft.

### Configuration and recovery

- Entered titles are trimmed and limited to 150 characters. The creation picker accepts up to 100 existing tags. The API defaults to matching any selected tag. A new Single shortcut starts empty with a title based on its item type. Existing shortcuts keep their saved titles. Type and view are set at creation.
- An Add rejected by layout validation stays in the wizard for review or retry. Existing capacity, collision, and uncertain-write checks remain part of the editor's Add path.
- Title and layout writes use separate requests. An interrupted Save keeps confirmed writes and leaves the remaining drafts available. **Check saved title** reads the latest value before another write. If a Single selection disappears before Save, the dialog reports the missing item and keeps the picker open when the container still exists.

### Verification

- Both targeted Dashboard unit tests passed. They cover compatible views and changed settings fields, tag match defaults, and draft handling after membership changes. [dashboardEditing.test.js](../../frontend/tests/dashboardEditing.test.js)
- All six focused Chromium regressions passed across the final targeted runs with the local mock API. They cover wizard validation, tagged and empty creation, stale versions, duplicate submission, capacity, and immediate persistence. They also cover inline titles across breakpoints, partial title-save recovery, Table, Catalog, and Calendar previews and filter saves, and Single search, pagination, keyboard and touch selection, replacement, clearing, and a missing-item response. [reliabilityBrowser.test.js](../../frontend/tests/reliabilityBrowser.test.js#L1344)
- Chromium checked dialog bounds and footer reachability at 320, 760, and 1,250 px and focus restoration to Add.
- ESLint passed for the changed frontend code and browser tests. The production build and Git whitespace check passed. Vite reported its existing bundle-size warning.
- After removing Single title entry, the creation, inline rename, and Single picker Chromium cases all passed. They verified that creation uses the default Single title even after switching from a view with a title and tags, that Single tiles show layout controls without a title field at all three breakpoints, and that repositioning and item selection still save. Targeted ESLint and the production build passed with the existing bundle-size warning.
- After making the cards advance on selection, the focused creation Chromium case passed. It checked keyboard focus on the next step, Back navigation, and the immediate Single request and its pending feedback. Targeted ESLint and the production build passed with the existing bundle-size warning.

### Manual visual review

- In both themes at phone, tablet, and desktop widths, inspect the wizard cards and footer as selecting a card advances the flow. On a short phone viewport, open the keyboard on a listing's finish step and check that Back and Finish remain reachable.
- Check the inline title inputs on narrow listing tiles and the move and remove controls on compact Single tiles. In Single settings, inspect long item titles, the clear control, the scrollable suggestions, and reachability of Save and Cancel with the keyboard open. Subjective visual approval is pending.

## CP10.6 — Single shortcut hover

### Overview

Single shortcuts use a surface tint and an inset edge on item hover. The compact initial and icon, expanded item details, and outline gear follow the existing Single layout. Catalog styling is deferred. [Single design reference](../design/dashboard/single-view.png)

### Files and entry points

| File | Important functions and callers |
|---|---|
| [DashboardSingle.jsx](../../frontend/src/components/dashboard/DashboardSingle.jsx#L37) | `DashboardSingle()` applies the first-tag background and existing contrast calculation, passes the hover colors to CSS, and opens the item through the existing modal context. |
| [dashboardGrid.css](../../frontend/src/components/dashboard/dashboardGrid.css#L55) | The Single item button gets the hover surface and inset edge when enabled on hover-capable devices. |
| [reliabilityBrowser.test.js](../../frontend/tests/reliabilityBrowser.test.js#L2152) | The focused Chromium case checks hover isolation, responsive truncation, and keyboard and touch interactions. |

### Execution flow

1. The item button inherits the shortcut's resting colors. When the pointer enters the button, CSS applies the theme accent colors for untagged items. For tagged items, it mixes the first-tag color 8% toward white for black text or toward black for white text. The text keeps its contrast color. The inset edge provides feedback even at the ends of the color range.
2. The gear sits above the item button as its own target. Moving the pointer onto it returns the item surface to rest. Activating the gear or the item button opens its existing dialog. CSS uses the current layout, focus indicator, and reduced-motion preference.

### Verification

- The focused Chromium regression passed against the local mock API. It checked light and dark tag colors and untagged items in both themes, the absence of an underline on hover, and the gear's separate hover and click behavior. At 320, 760, and 1,250 px it checked compact and expanded presentations, long-text truncation, and control bounds. It also checked visible keyboard focus and item opening by keyboard and touch.
- Targeted ESLint, the production build, and the Git whitespace check passed. Vite reported its existing bundle-size warning.

### Manual visual review

- In both themes at phone, tablet, and desktop widths, compare the compact initial and icon and the expanded details with the reference. Include a long title and summary and both light and dark tag colors.
- Move the pointer from the item onto the outline gear to check the tint and gear spacing. Tab to both controls and inspect their focus indicators. Subjective visual approval is pending.

## CP11 — Final verification and documentation

### Overview

Dashboard V1 supports saved Table, Catalog, Calendar, and Single containers. The [Dashboard guide](../features/dashboard.md#using-containers) records the current wizard, controls, and responsive layouts. The [database schema](../database-schema.md#layout), [validation rules](../design/draft-database-validators.md#containers), and [API documentation](../features/dashboard.md#api) describe the separate layout bounds, endpoint contracts, and recovery behavior. CP1–CP10.6 supplied the application changes. CP11 corrected two regression fixtures and synchronized the documentation.

### Regression results

| Check | Result |
|---|---|
| Backend full discovery | Python 3.12.16 on Linux with disposable MongoDB 8.0.38 at port 27179. The full run passed 249 of 250 tests, with one fixture error and zero skips. All 11 file-access cases passed after the fixture correction, accounting for all 250 tests. |
| Frontend full regression | Node 24.19.0 and Chromium 158.0.8127.108. The full run passed 138 of 140 tests, with two Calendar automation failures and zero skips. Both Calendar cases passed on the targeted rerun, accounting for all 140 tests, including 31 Chromium cases. |
| Build and static checks | Full ESLint, the production build against the live API URL, and the Git whitespace check passed. The existing Vite warning for an entry bundle over 500 kB remains. |

- The backend run exercised the previously Linux-gated file tests and the MongoDB integrations for container authentication, ownership, capacity, structural rectangles, layout versions, swaps and collision checks, reference cleanup, account deletion, demo reset, Library sorting and cursors, and recurring occurrences.
- The Linux streaming test now provides the containers collection used during file deletion and asserts the owner-scoped reference cleanup. Other file-access assertions are preserved. [File-access regression](../../backend/tests/test_file_access.py#L351)
- The Calendar test driver waits for pointer hit targets and selected values. It sends a complete Enter key event from the year search and waits for the picker to close before using the next control. [Calendar test driver](../../frontend/tests/reliabilityBrowser.test.js#L2616)

### Live browser results

The production frontend opened in Chromium against a loopback FastAPI instance, a disposable MongoDB database, and a temporary upload root. Two disposable accounts exercised isolation. The backend served its generated OpenAPI and the current container routes.

| Scenario | Verified outcome |
|---|---|
| Wizard and content | The wizard created all four views. Single creation used its default title immediately. Calendar creation saved the chosen tag. Single settings selected and opened same-type Note and File items. |
| Independent views | Table and Catalog each loaded a second page from the real Library API. Paging one left the other at its own position. Table filters previewed, saved, and canceled independently. Calendar followed a cursor across more than 250 tagged recurring occurrences and excluded the unrelated tag. |
| Layout and drafts | The browser matched the saved 12/6/2-column positions at desktop, tablet, and phone widths. A mouse swap, resize, and inline rename survived Save. Cancel discarded a move and title edit. A different breakpoint's stored rectangles stayed intact. |
| Invalid and legacy geometry | An API-valid legacy rectangle was repaired in the preview and persisted only on Save. An intentionally overlapping fixture produced a retryable Dashboard error. Retry restored the grid after the fixture was repaired. |
| Interrupted writes | A concurrent update caused a real `409` and the browser recovered the compatible local draft. A one-shot fault after a temporary MongoDB move caused a real `503`. The partial snapshot was collision-free and retry finished the swap. Chromium also dropped an acknowledgment after a separate real layout write and the editor confirmed the persisted change by readback. |
| Persistence and refresh | Removing a file shortcut kept the file. Reload and logout/login preserved the owner's saved settings and layouts and isolated the other account. Live Library sorting, filtering, and paging, Note editing, File upload and byte-for-byte preview and download, Form submission and result refresh, and Event editing and recurrence exclusion passed. |

### Environment and remaining limitations

- Docker and Chromium required host access from this workspace. The disposable MongoDB mount needed write permissions for the image's process. The isolated Linux and live checks ran after those setup issues were resolved.
- Layout batches and title patches remain separate writes. Confirmed work can survive a canceled recovery, and a failed acknowledgment requires readback. Pending backend recovery and the per-owner write lock belong to one API process.
- Catalog visual redesign and Google sign-in remain deferred. The Vite bundle-size warning is accepted for V1.

### Manual visual review

- In both themes at phone, tablet, and desktop widths, inspect the wizard, the editing dock near the bottom of a long Dashboard, and inline titles and filter controls on narrow tiles.
- Check Catalog card and empty-state spacing, Calendar navigation and day overflow, and compact and expanded Single tiles with light and dark tag colors. Verify the Single hover tint and outline gear visually. Subjective visual approval is pending.
