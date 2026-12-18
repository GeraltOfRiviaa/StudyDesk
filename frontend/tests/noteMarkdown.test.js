import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { allowMarkdownFormattingHtml, noteImageId, noteImageSource, resolveMarkdownReferences, safeMarkdownLink } from "../src/lib/noteMarkdown.js"

test("the note viewer renders GFM and permits only bare formatting HTML", () => {
    const markdown = ["# Study", "", "<u>underline</u> and ~~strike~~", "",
        "<u class=example>ordinary text</u>", "", "- [x] Done", "", "| Column |", "| - |", "| Value |", "",
        "<span>discard formatting</span>", "", "[unsafe](unsupported:example) [safe](https://example.com)",
        "", "`<u>`", "", "<div>discard arbitrary HTML blocks</div>"].join("\n")
    const html = renderToStaticMarkup(createElement(Markdown, {
        remarkPlugins: [remarkGfm, allowMarkdownFormattingHtml],
        urlTransform: safeMarkdownLink,
    }, markdown))
    assert.match(html, /<h1>Study<\/h1>/)
    assert.match(html, /<u>underline<\/u> and <del>strike<\/del>/)
    assert.match(html, /<input type="checkbox" disabled="" checked=""/)
    assert.match(html, /<table>/)
    assert.match(html, /<a>unsafe<\/a> <a href="https:\/\/example.com">safe<\/a>/)
    assert.match(html, /<code>&lt;u&gt;<\/code>/)
    assert.doesNotMatch(html, /class="example"|<span>|<div>/)
})

test("only canonical StudyDesk image destinations resolve to file IDs", () => {
    const id = "abcdef0123456789abcdef01"
    assert.equal(noteImageId(noteImageSource(id.toUpperCase())), id)
    for (const source of ["", "https://example.com/image.png", `STUDYDESK-FILE:${id}`, `studydesk-file:${id}\n`, `studydesk-file:${id}?download`]) {
        assert.equal(noteImageId(source), undefined)
    }
})

test("rich import expands an image reference using its first definition", () => {
    const source = noteImageSource("0123456789abcdef01234567")
    const tree = { type: "root", children: [
        { type: "paragraph", children: [{ type: "imageReference", identifier: "diagram", alt: "Diagram" }] },
        { type: "definition", identifier: "diagram", url: source },
        { type: "definition", identifier: "diagram", url: "https://example.com/image.png" },
    ] }
    resolveMarkdownReferences(tree)
    assert.equal(tree.children.length, 1)
    assert.deepEqual(tree.children[0].children[0], {
        type: "image", identifier: "diagram", url: source, alt: "Diagram", title: undefined,
    })
})

test("note link destinations are limited to web links, email and relative paths", () => {
    for (const value of ["/library", "#section", "https://example.com", "mailto:student@example.com"]) {
        assert.equal(safeMarkdownLink(value), value)
    }
    for (const value of ["//example.com", "unsupported:example", "https:\\example.com", "https://example.com\n"]) {
        assert.equal(safeMarkdownLink(value), undefined)
    }
})
