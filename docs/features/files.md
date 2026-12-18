# Files

Files V1 supports uploads, previews, downloads, title and tag edits, links, and deletion. It currently supports PDF, PNG, and JPEG. Binary replacement, public sharing, additional formats, antivirus scanning, and multi-process operation are outside V1.

## Using files

Choose **Add item → File** to upload a PDF, PNG, or JPEG. Open the File in View to see saved metadata and preview or download the content. Turn off **View** to edit the title, tags, or links. Deletion removes the binary along with the File record and its links. [File size and quota settings](../configuration.md#file-storage)

PNG and JPEG Files can also be inserted or uploaded from the Note editor. These uploads use the same Files service and remain in the Library if the Note draft is discarded. Saving a Note adds an automatic reference for each embedded File. Deleting the File removes its references and leaves a placeholder wherever it was embedded. [Editor image flow](markdown-editor.md#image-selection-upload-and-rendering)

## Data flow

1. `FileCreateModal` submits through `useFileUpload()`. `uploadFile()` sends a multipart request with the binary and metadata. The backend validates the request and hands the upload to `FileUploadService.upload()`. This service checks capacity and validates the content, reserves a MongoDB metadata row, stages the binary in managed storage, and marks the row ready after publishing the binary. The modal uses the returned ID to save typed links. If a link write fails after a confirmed upload, the modal reports partial success and closes. Reopen the stored File in the Library to retry the links. [Create modal](../../frontend/src/components/files/FileCreateModal.jsx) · [Upload hook](../../frontend/src/hooks/useFileUpload.js) · [API client](../../frontend/src/api/filesApi.js) · [Upload service](../../backend/core/files.py)
2. The detail modal uses `useFileManagement()` to read the owned metadata and links. `useFileContent()` retrieves an image preview or checks the PDF preview URL. The content routes read the owned ready record before serving its binary. Preview or download failures have their own feedback and retry actions. [Update modal](../../frontend/src/components/files/FileUpdateModal.jsx) · [Content hook](../../frontend/src/hooks/useFileContent.js) · [Files router](../../backend/routers/files.py)
3. A metadata save writes changed fields before synchronizing links. Confirmed metadata stays visible if link synchronization fails. Deletion uses `FileDeletionService`, and startup and periodic recovery reconcile interrupted file operations. Relevant account queries refresh after writes settle. Check the Library before retrying an unconfirmed upload. [Management hook](../../frontend/src/hooks/useFileManagement.js) · [Deletion service](../../backend/core/file_deletion.py) · [Recovery service](../../backend/core/file_recovery.py)

## API

- `POST /files/` accepts a multipart binary `file` (PDF, PNG, or JPEG) and a text `metadata` field containing JSON, such as `{"title":"Slides"}`. `GET /files/` lists ready Files. `GET`, `PATCH`, and `DELETE` on `/files/{id}` read, edit title or tags, and delete an owned File.
- `GET /files/{id}/preview` streams images and PDFs inline. Open PDFs directly in a new tab on the authenticated API origin. The response restricts framing. PDF preview security relies on isolation provided by the native browser viewer. Use `GET /files/{id}/download` for an attachment when the browser cannot preview PDFs. Both routes support single byte ranges.

`GET /files/` returns an array with `X-Has-More` and, when there is another page, `X-Next-Cursor`. Use the same filters and sort on continuation. [File and text handling](../security.md#file-and-text-handling)
