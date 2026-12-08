export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
export const FILE_TITLE_LIMIT = 150
const FILE_FORMATS = { pdf: "PDF", png: "PNG", jpg: "JPEG", jpeg: "JPEG" }
export const fileFormat = mimeType => ({
    "application/pdf": "PDF", "image/png": "PNG", "image/jpeg": "JPEG",
})[mimeType] ?? "Unknown"
export const FILE_ACCEPT = Object.keys(FILE_FORMATS).map(extension => `.${extension}`).join(",")

export function getFileSelection(files) {
    if (files.length !== 1) throw new Error("Select one file.")
    const [file] = files
    const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase()
    const format = Object.hasOwn(FILE_FORMATS, extension) ? FILE_FORMATS[extension] : null
    if (!format) throw new Error("Select a PDF, PNG, JPG, or JPEG file.")
    if (!file.size) throw new Error("The selected file is empty.")
    if (file.size > MAX_UPLOAD_BYTES) throw new Error("The selected file exceeds 10 MiB.")
    return { file, format }
}

export function suggestFileTitle(filename) {
    const stem = filename.slice(0, filename.lastIndexOf(".")).trim()
    return Array.from(stem).slice(0, FILE_TITLE_LIMIT).join("")
}

export function replaceFilePreview(previousUrl, imageFile) {
    if (previousUrl) URL.revokeObjectURL(previousUrl)
    return imageFile ? URL.createObjectURL(imageFile) : null
}

export function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}
