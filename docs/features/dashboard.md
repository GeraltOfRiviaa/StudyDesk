# Dashboard

The Dashboard is an account-specific arrangement of containers. It uses existing Library rows, event occurrences, and item details as container content.

## Using containers

- **Add container** opens the type cards. Selecting a type opens its compatible views. Selecting Table, Catalog, or Calendar opens the title and optional tags step. Selecting Single immediately creates an empty shortcut with a default title. Type and view are fixed at creation.
- Notes, Files, and Quizzes support Table, Catalog, and Single. Events support Calendar and Single. Table and Catalog have independent, cursor-paginated listings. Calendar shows filtered monthly occurrences. The Single outline gear lets you select, replace, or clear a same-type item. Table, Catalog, and Calendar provide filter previews with their own Save and Cancel.
- **Edit dashboard** enables moving, resizing, and swapping, plus inline renaming for Table, Catalog, and Calendar. The dock Save persists titles and layout changes, and Cancel discards outstanding drafts. Add and confirmed Remove take effect immediately. Removing a container keeps the displayed items.
- The grid stores independent desktop, tablet, and mobile rectangles and displays 12, 6, or 2 columns based on its measured width. Review and Save to persist proposed repairs for legacy layouts. The API separately enforces structural geometry, version, and collision checks. [Geometry and limits](../database-schema.md#layout) · [Checkpoint log](../progress/dashboard-v1.md)

---

## Data flow

1. The Dashboard renders the grid from `useContainers()`. `fetchContainers()` calls `GET /containers/` and receives the stored containers and breakpoint versions. The API scopes reads to the user and loads the `containers` collection. The grid selects the saved rectangle for its measured breakpoint. [Dashboard page](../../frontend/src/pages/Dashboard.jsx) · [Container hook](../../frontend/src/hooks/useContainers.js) · [Containers router](../../backend/routers/containers.py)
2. Table and Catalog load cursor pages through `useDashboardListing()` and the shared Library API. Calendar calls the Event occurrence API for the visible month. Single reads the pinned item through its detail API and can open the shared modal. [Listing hook](../../frontend/src/hooks/useDashboardListing.js) · [Calendar hook](../../frontend/src/hooks/useDashboardCalendar.js) · [Single hook](../../frontend/src/hooks/useDashboardSingle.js)
3. `useDashboardEditor()` keeps a draft of layout and title changes. The wizard and settings actions send writes through `containersApi.js`. `save_layouts()` plans collision-free moves under the account lock and writes them to MongoDB. After a successful save, the UI refreshes the saved container snapshot. After an interrupted save, it reads back the snapshot so the user can review confirmed changes before retrying. [Dashboard editor hook](../../frontend/src/hooks/useDashboardEditor.js) · [API client](../../frontend/src/api/containersApi.js) · [Container service](../../backend/core/containers.py)

## API

| Method and path | Behavior |
|---|---|
| `GET /containers/` | List owned containers and return one layout version per breakpoint. |
| `GET /containers/{container_id}` | Read one owned container. |
| `POST /containers/` | Validate settings, references, and the three client-supplied rectangles and version tokens. |
| `PATCH /containers/{container_id}` | Change settings while preserving the original type and view. |
| `PATCH /containers/layout` | Apply rectangle changes using the current versions for the submitted breakpoints. |
| `DELETE /containers/{container_id}` | Delete the container while preserving its displayed items and their tags and links. |

Requests require the session cookie. Container writes also use the app's origin checks. Creation includes `layout` with `desktop`, `tablet`, and `mobile` rectangles, and `expected_versions` with all three tokens from `GET /containers/`. The Dashboard wizard supplies the settings and calculates the initial rectangles. Layout batches take version tokens for the submitted breakpoints. Stale tokens, collisions, or exceeding the 30-container capacity return `409`. Invalid geometry returns `422`. The [layout schema](../database-schema.md#layout) separates API structural bounds from the frontend sizing rules.

The backend stages swap and cycle moves through collision-free temporary positions. Layout saves can report confirmed steps and an uncertain step on `503`. Read the saved snapshot before retrying since some moves may already be stored. Layout versions track membership and geometry per breakpoint. Settings patches preserve those versions and store only supplied settings. The Dashboard dock saves inline title patches separately from the layout batch. Listing and Calendar filters and Single item selection save through the same settings endpoint.

Table and catalog containers use the [Library listings](library.md#query-parameters). Calendar containers use filtered event occurrences. Single view uses the existing item detail endpoints. For a form, `GET /forms/{form_id}/responses?limit=1` returns the latest completed result in the current results revision, or an empty `items` array. The next-occurrence endpoint returns the next future start for an event, including schedules beyond the monthly window.

Item deletion clears the matching single-view `item_id`. Tag deletion removes the selected filter IDs and persists a null match when the last filter tag is removed. Pending container writes are settled under the owner's lock before these deletion workflows continue.
