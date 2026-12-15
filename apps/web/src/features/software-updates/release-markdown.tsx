import { Fragment, type ReactNode } from 'react'

function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let index = 0
  let key = 0
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\((https:\/\/[^)\s]+)\))/g
  for (const match of text.matchAll(pattern)) {
    if (match.index === undefined) continue
    if (match.index > index) nodes.push(text.slice(index, match.index))
    if (match[1]) {
      nodes.push(
        <code key={key++} className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
          {match[1].slice(1, -1)}
        </code>,
      )
    } else if (match[2]) {
      nodes.push(<strong key={key++}>{match[2].slice(2, -2)}</strong>)
    } else if (match[3]) {
      const link = /^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/.exec(match[3])
      nodes.push(
        <a
          key={key++}
          href={link![2]}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="underline underline-offset-2"
        >
          {link![1]}
        </a>,
      )
    }
    index = match.index + match[0].length
  }
  if (index < text.length) nodes.push(text.slice(index))
  return nodes
}

/**
 * Safe restricted Markdown renderer for release metadata. It never injects
 * HTML, scripts, iframes or unsafe link protocols; all content is rendered as
 * escaped React text nodes.
 */
export function ReleaseMarkdown({ text }: { text: string | null }) {
  if (!text?.trim()) return <p className="text-muted-foreground">None provided.</p>
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let paragraph: string[] = []
  let list: string[] = []
  let code: string[] | null = null
  const flushParagraph = () => {
    if (!paragraph.length) return
    blocks.push(
      <p key={blocks.length} className="leading-relaxed">
        {inline(paragraph.join(' '))}
      </p>,
    )
    paragraph = []
  }
  const flushList = () => {
    if (!list.length) return
    blocks.push(
      <ul key={blocks.length} className="list-disc space-y-0.5 pl-4">
        {list.map((item, i) => (
          <li key={i}>{inline(item)}</li>
        ))}
      </ul>,
    )
    list = []
  }
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      flushParagraph()
      flushList()
      if (code) {
        blocks.push(
          <pre
            key={blocks.length}
            className="overflow-x-auto rounded border bg-muted/50 p-2 font-mono text-[10px]"
          >
            {code.join('\n')}
          </pre>,
        )
        code = null
      } else code = []
      continue
    }
    if (code) {
      code.push(line)
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line.trim())
    if (heading) {
      flushParagraph()
      flushList()
      const level = heading[1]!.length
      const className =
        level <= 1
          ? 'text-sm font-semibold'
          : level === 2
            ? 'text-xs font-semibold'
            : 'text-[11px] font-semibold uppercase tracking-wide'
      blocks.push(
        <div key={blocks.length} className={className}>
          {inline(heading[2]!)}
        </div>,
      )
      continue
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line)
    if (bullet) {
      flushParagraph()
      list.push(bullet[1]!)
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      flushList()
      continue
    }
    flushList()
    paragraph.push(line.trim())
  }
  if (code) {
    blocks.push(
      <pre
        key={blocks.length}
        className="overflow-x-auto rounded border bg-muted/50 p-2 font-mono text-[10px]"
      >
        {code.join('\n')}
      </pre>,
    )
  }
  flushParagraph()
  flushList()
  return <Fragment>{blocks}</Fragment>
}
