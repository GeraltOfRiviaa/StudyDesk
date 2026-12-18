import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { allowMarkdownFormattingHtml, noteImageId, safeMarkdownLink } from "@/lib/noteMarkdown"
import { NoteImage } from "./NoteImage"
import "./markdown.css"

const remarkPlugins = [remarkGfm, allowMarkdownFormattingHtml]

function Link({ href, children, title }) {
    return href ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>
}

function Table({ children }) {
    return <div className="markdown-table-scroll"><table>{children}</table></div>
}

const components = { a: Link, table: Table, img: ({ src, alt, title }) => <NoteImage id={noteImageId(src)} alt={alt} title={title} /> }
const inlineElements = ["strong", "em", "u", "del", "code", "sub", "sup"]

export default function MarkdownViewer({ content, inline = false }) {
    const markdown = <Markdown remarkPlugins={remarkPlugins}
        urlTransform={(value, property) => property === "href" ? safeMarkdownLink(value) : noteImageId(value) ? value : undefined}
        allowedElements={inline ? inlineElements : undefined} unwrapDisallowed={inline}
        components={components}>{content}</Markdown>

    return inline ? markdown : <div className="note-markdown prose prose-sm dark:prose-invert max-w-none">{markdown}</div>
}
