# Library

The Library browses all owned Notes, Files, Events, and Quizzes. Its default is all item types, 30 rows per page, sorted by most recently updated. Tag browsing has its own mode and supports tag management.

## Query parameters

- Item listings accept `sort=updated_at`, `created_at`, `title`, or `tags` with `order=asc` or `desc`. Tag sorting uses the alphabetically first owned tag name with case-insensitive collation. Rows with no resolvable tag sort last in both directions. Equal sort values use item type ascending and item ID in the requested direction.
- `GET /library?include_description=true` includes the existing description when a form or event has one. The default response contains the table fields. Both projections use the same cursor.
- Tag filters accept repeated `tags` and an optional `match`. Omit both to apply no tag restriction. `none` matches only untagged items and accepts no tag IDs. `any`, `all`, and `exact` require tags. Providing tags with no match uses `any`. Invalid combinations return `400`.
- An empty type selection shows all supported types. The Library API accepts collection names such as `collections=events` and uses typed IDs for selected items. File rows are limited to ready uploads.

## Data flow

1. The Library gets filters and sorting from `useLibraryFilters()` and debounces the title search. `useLibrary()` starts an account-scoped infinite query. `fetchLibrary()` sends effective filters and the current cursor to `GET /library`. [Library page](../../frontend/src/pages/Library.jsx) · [Filters](../../frontend/src/hooks/useLibraryFilters.js) · [Library hook](../../frontend/src/hooks/useLibrary.js) · [API client](../../frontend/src/api/libraryApi.js)
2. `get_items()` passes the owner and filters to `filtered_list()`. The collection mapping limits the source collections. MongoDB applies owner, title, type and tag filtering, merges the lightweight projections, and sorts the results. The cursor preserves sort context and the tie-breakers. The response supplies `items`, `has_more`, and `next_cursor`. [Library entry point](../../backend/main.py#L82) · [Search and sorting](../../backend/core/search.py) · [Collection mapping](../../backend/core/collections.py)
3. The UI combines loaded pages and deduplicates entries by type and ID. A row opens the shared item modal, which loads full details separately. A selection keeps both the item type and ID for bulk requests. [Item modal renderer](../../frontend/src/components/items/ItemsModalRenderer.jsx) · [Selection hook](../../frontend/src/hooks/useLibrarySelection.js)

## Pagination and recovery

Use each `next_cursor` with the same effective filters, sort, and direction. A cursor rejected with HTTP 422 is recovered through **Reload results**. The Library keeps loaded rows and selection visible until you reload. Reload starts at the top with the same filters, then keeps only selected IDs present on the new first page and turns off select-all carryover.

Cursor ordering is stable while data is unchanged. Editing an item's sort value or renaming a tag between requests can move it across a page boundary. See [testing](../testing.md#frontend-tests) for the pagination checks.

## Tags, links, and bulk operations

Tag browsing and pickers read bounded cursor pages from `GET /tags/library`. Item tag badges use `POST /tags/lookup` with up to 100 IDs. Tags can share a display name and are identified by ID. Before an item or container stores tags, the API verifies all selected IDs belong to the account. Renaming, recoloring, and deleting tags use the tag router. Deletion clears owned references before removing the tag. A tag created inline stays available if the user later closes the parent editor. [Tag router](../../backend/routers/tags.py) · [Tag reference rules](../database-schema.md#tags-master_tags-in-diagram)

The shared item editor reads links by item type and ID through the authenticated Links API. Creating a manual reference validates both endpoints and checks both directions for an existing pair. The API adds the manual origin to an existing automatic image reference. Removing a manual reference preserves any embedded-image origin. [Link API client](../../frontend/src/api/linkApi.js) · [Links router](../../backend/routers/links.py) · [Automatic image references](markdown-editor.md#automatic-references)

The bulk API batches up to 100 targets per request. `POST /bulk/tags/add` appends missing tags. `POST /bulk/tags/remove` clears tag arrays. `POST /bulk/links/remove` removes manual origins involving the targets. `POST /bulk/delete` runs each item's deletion workflow. The client refreshes affected queries and reports completed targets separately from unresolved ones when a request partly succeeds. [Bulk API client](../../frontend/src/api/bulkApi.js) · [Bulk router](../../backend/routers/bulk.py) · [Retry behavior](../architecture.md#data-integrity-and-retries)
