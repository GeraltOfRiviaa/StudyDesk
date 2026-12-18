const imageUri = /^studydesk-file:([a-fA-F0-9]{24})(?![\s\S])/

export const isNoteImageType = type => type === "image/png" || type === "image/jpeg"
export const noteImageSource = id => `studydesk-file:${id}`

export function noteImageId(source) {
    // Keep the scheme case-sensitive to match the backend. MongoDB ID casing is immaterial.
    return imageUri.exec(source ?? "")?.[1].toLowerCase()
}

export function safeMarkdownLink(value) {
    if (!value || /[\s\p{Cc}\\]/u.test(value) || value.startsWith("//")) return undefined
    const scheme = /^[a-z][a-z\d+.-]*:/i.exec(value)?.[0].toLowerCase()
    return !scheme || ["http:", "https:", "mailto:"].includes(scheme) ? value : undefined
}

export function resolveMarkdownReferences(tree) {
    const definitions = new Map()
    for (const node of tree.children) {
        if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
    }
    if (!definitions.size) return

    function resolve(node) {
        if (!node.children) return
        node.children = node.children.filter(child => child.type !== "definition").map(child => {
            if (child.type === "imageReference" || child.type === "linkReference") {
                const definition = definitions.get(child.identifier)
                if (definition) {
                    const { url, title } = definition
                    child = { ...child, type: child.type === "imageReference" ? "image" : "link", url, title }
                }
            }
            resolve(child)
            return child
        })
    }
    // MDXEditor imports inline links and images. Resolve definitions before its visitors run.
    resolve(tree)
}

export function allowMarkdownFormattingHtml() {
    // Turn the few attribute-free formatting tags into ordinary AST elements.
    // Every other raw HTML node is discarded before React sees the tree.
    function filter(node) {
        if (!node.children) return
        const stack = [{ children: [] }]
        for (const child of node.children) {
            const parent = stack.at(-1)
            if (child.type !== "html") {
                filter(child)
                parent.children.push(child)
                continue
            }
            const tag = /^<(\/?)(u|code|sub|sup)>$/.exec(child.value)
            if (!tag) continue
            if (!tag[1]) stack.push({ type: "inlineFormatting", data: { hName: tag[2] }, children: [] })
            else if (parent.data?.hName === tag[2]) {
                stack.pop()
                stack.at(-1).children.push(parent)
            }
        }
        // Keep the content of unmatched opening tags as text or ordinary Markdown.
        while (stack.length > 1) {
            const { children } = stack.pop()
            stack.at(-1).children.push(...children)
        }
        node.children = stack[0].children
    }
    return filter
}
