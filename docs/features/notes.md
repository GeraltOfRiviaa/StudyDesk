# Markdown notes

Create a Note from the Library and open it to read the rendered Markdown. Turn off **View** to edit the title, content, tags, and links. The editor offers rich text and Markdown source modes, including embedded PNG and JPEG File items. The note content limit is 10,000 characters. [Markdown editor](markdown-editor.md) · [Note model](../../backend/models/note.py)

## Data flow

1. The Library, Dashboard, and linked-item badges pass the Note type and ID to the shared modal provider. The renderer calls `getNote(id, { signal })`, which sends `GET /notes/{note_id}`. The router uses `get_item()` to fetch the owner-scoped MongoDB document from `notes`, and `to_note()` builds the response passed to `UpdateNote`. Links load separately so the header can show them alongside tags. [Modal renderer](../../frontend/src/components/items/ItemsModalRenderer.jsx) · [Note API client](../../frontend/src/api/notesApi.js) · [Note router](../../backend/routers/notes.py) · [Response mapping](../../backend/core/notes.py)
2. `NoteCreateModal` sends the title, Markdown content, and selected tag IDs to `POST /notes/`. `create_note()` validates tag ownership through `prepare_item_create()`, adds the owner and timestamps, and inserts the Note. The API synchronizes automatic image references. The frontend passes `inserted_id` to `syncItemLinks()` for manual links. [Create modal](../../frontend/src/components/notes/NoteCreateModal.jsx) · [Item helpers](../../backend/core/items.py) · [Link API client](../../frontend/src/api/linkApi.js)
3. `UpdateNote` sends the draft in an owned `PATCH`. The API saves the Markdown and reconciles automatic image references, then the modal applies manual link changes. A confirmed text save survives an interrupted link write. The next reference read retries pending automatic changes. If creation cannot be confirmed, check the Library before submitting again. The modal refreshes relevant account queries after writes settle. Delete also refreshes affected container data. [Note editor](../../frontend/src/components/notes/NoteUpdateModal.jsx) · [Modal refresh](../../frontend/src/hooks/useModalWork.js)

## API

| Method and path | Behavior |
| --- | --- |
| `GET /notes/` | List lightweight owned rows as a JSON array, 50 by default and up to 100 per page. Use `X-Has-More` and, when present, pass `X-Next-Cursor` as the next request's `cursor`. |
| `POST /notes/` | Create a Note and return `inserted_id`. |
| `GET /notes/{note_id}` | Read the owned Note, including its Markdown content. |
| `PATCH /notes/{note_id}` | Update supplied fields, including content or tags. Omitted fields keep their values. |
| `DELETE /notes/{note_id}` | Remove the Note and related references. Retry deletion if the API reports interrupted cleanup. |

[Library query parameters](library.md#query-parameters) · [Shared View and Edit behavior](../architecture.md#item-modals-and-session-state)
