export function downloadBlob(blob, filename) {
    const link = document.createElement("a")
    const url = URL.createObjectURL(blob)
    link.href = url
    link.download = filename
    try {
        document.body.append(link)
        link.click()
    } finally {
        link.remove()
        // Give the browser time to consume the URL independently of the editor's lifecycle.
        setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
}
