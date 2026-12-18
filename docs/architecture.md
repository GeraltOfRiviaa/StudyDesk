# Application architecture

StudyDesk keeps owned Notes, Files, Events, and Quizzes in separate MongoDB collections. The Library browses those items together. The Dashboard saves containers that display them through Table, Catalog, Calendar, and Single views. Tags are owned documents referenced by ID, and the links collection stores bidirectional typed relationships. [Database schema](database-schema.md) · [Library](features/library.md) · [Dashboard](features/dashboard.md)

## Request and data flow

1. React Router selects the page. Components and hooks call the shared API client, which sends browser cookie credentials. TanStack Query manages account-scoped reads and updates. [Routes](../frontend/src/App.jsx) · [API client](../frontend/src/api/client.js) · [Account query refresh](../frontend/src/lib/accountQueries.js)
2. FastAPI applies origin checks to writes, resolves the authenticated account, and lets Pydantic validate request data. Feature routers choose the appropriate business logic and response model. Dedicated item endpoints still serve detail views and other clients. [API setup and Library route](../backend/main.py) · [Routers](../backend/routers)
3. Shared helpers map typed IDs to known collections and perform asynchronous, owner-scoped MongoDB operations. MongoDB stores BSON ObjectIds and UTC dates. API response models expose IDs as strings. Lists use lightweight projections and details load separately. File metadata uses MongoDB, and binaries use the managed uploads volume. [MongoDB connection](../backend/database.py) · [Collection mapping](../backend/core/collections.py) · [Files](features/files.md)
4. The frontend renders the response or surfaces the error, then refreshes relevant account-scoped entries on write settlement. The API can finish a write already sent while the browser is closing a modal or canceling a request. [Modal write handling](../frontend/src/hooks/useModalWork.js)

Application errors can include a stable `code` and safe `params` alongside the existing English `detail`. Request validation includes Pydantic error types and field locations. The frontend translates these codes and retains the original response for recovery decisions. [Error handling contract](localization-v1.md#localized-api-errors)

## Item modals and session state

Notes, Files, Events, and Quizzes open in **View** from the Library, Dashboard, or a linked item. The header shows the title, tags, and clickable links. Notes display Markdown, Files show metadata and preview actions, Events summarize the saved schedule, and Quizzes show details and completed-attempt scores.

Turn off **View** to edit fields, tags, and links or use **Save changes** and **Delete**. Use the header **X** to close in either mode. Closing or switching back to View prompts before discarding unsaved edits. Creation and confirmation dialogs still offer **Cancel**. [Item modal checkpoint log](progress/item-view-modes.md#cp4--final-frontend-verification)

Shared dialogs use 16 px side margins on phones, 80% of the viewport width from 640 px, and 70% from 1024 px. The dedicated image viewer uses the full viewport. [Shared dialog](../frontend/src/components/ui/dialog.jsx) · [Item modal renderer](../frontend/src/components/items/ItemsModalRenderer.jsx)

A protected API response with HTTP `401` triggers a shared session check. Confirmed expiration clears private state and redirects to Login. A temporary check failure offers Retry when the account is unknown and preserves the current view for a verified account. The server authorizes requests independently. Session teardown applies to the tab that observes it. [Auth provider](../frontend/src/providers/AuthProvider.jsx) · [Item modal provider](../frontend/src/providers/ItemModalProvider.jsx)

## Data integrity and retries

Routes that coordinate item, tag, link and account writes acquire the per-user lock once through `get_account_writer`. The lock covers ownership checks, preflight and writes. Core helpers called by those routes must not acquire the same lock again. Waiting and active requests keep the lock alive, and its weak registry entry expires when the last request releases its reference.

The lock coordinates one API process. Standalone MongoDB cannot roll back work across documents or collections. A bulk 503 reports completed `{type, id}` targets separately from acknowledged modification or deletion counts. Retry the unresolved targets. A timed-out or canceled database command can still have an unknown outcome. Tag deletion retries recheck ownership and usage, then continue removing any remaining references before deleting the tag.

The shared cleanup functions remove dependent references before final deletion where possible. After a partial bulk write, the UI refreshes affected reads and retries unresolved targets. For endpoint-specific exceptions, use the relevant [feature guide](README.md#features). For regression commands, use [testing](testing.md). [Account writer](../backend/core/security.py) · [Item cleanup](../backend/core/items.py) · [Bulk operations](../backend/core/bulk.py)

## Validation and startup

The request models enforce supported field constraints, including formats, lengths, allowed values, and cross-field rules where applicable. Access and reference checks run before writes. MongoDB enforces the baseline indexes, including identity and typed-link uniqueness. The FastAPI startup sequence verifies upload storage, initializes indexes, and reconciles file state before serving requests. [Validation and ownership](security.md) · [Index deployment](deployment.md#database-index-deployment) · [FastAPI startup](../backend/main.py#L37)
