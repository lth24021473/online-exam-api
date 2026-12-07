import { memo } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'
import './RichContent.css'

const REMARK_PLUGINS = [remarkGfm, remarkMath]
const REHYPE_PLUGINS = [rehypeKatex, rehypeHighlight]

interface RichContentProps {
  content: string
  inline?: boolean
  className?: string
}

function safeUrlTransform(url: string): string {
  const trimmed = url.trim().toLowerCase()
  if (
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('vbscript:') ||
    trimmed.startsWith('data:text/html')
  ) {
    return ''
  }
  return defaultUrlTransform(url)
}

const RichContent = memo(function RichContent({
  content,
  inline = false,
  className = '',
}: RichContentProps) {
  const classes = `rich-content${inline ? ' rich-content-inline' : ''}${className ? ` ${className}` : ''}`
  return (
    <div className={classes}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        urlTransform={safeUrlTransform}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
})

export default RichContent
