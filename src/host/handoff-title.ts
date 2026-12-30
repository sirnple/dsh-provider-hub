/**
 * Give Agent Provider handoff sessions a durable title.
 *
 * DSH's title service only derives automatic titles from human messages
 * (`source.kind === "user"`). A handoff's first context is `acp-handoff`, so
 * the new session otherwise stays unnamed. This hook reads only that handoff
 * document and uses the public sessionTitle.rename() API; it never alters the
 * document or the title of a normal session.
 */

const GENERIC_HEADINGS = /^(?:会话交接文档|对话交接文档|交接文档|会话交接摘要|会话交接摘要文档|conversation handoff|session handoff|handoff|handoff document|handoff summary)$/i
const GOAL_HEADINGS = /^#{2,4}\s*(?:用户目标|用户的目标|工作区与目标|目标|user goal|goal|objective)\s*$/i
const CLAUSE_BREAKS = /[，,。；;！？!?]|\s+-\s+/
const LEGACY_MISREAD_TITLES = new Set(['以下交接文档是背景资料', 'The handoff below is background'])

function isLegacyMisreadTitle(current: any) {
  return current?.source?.kind === 'user' && LEGACY_MISREAD_TITLES.has(current.title)
}

function inlinePlain(text: any) {
  return String(text)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function clipUtf8(text: any, maxBytes: any = 96) {
  let output = ''
  for (const character of text) {
    if (Buffer.byteLength(output + character, 'utf8') > maxBytes) break
    output += character
  }
  return output.trim()
}

/** Parse the first balanced JSON object at `start`, ignoring trailing prose. */
function leadingJsonObject(text: any, start: any) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') {
      inString = true
    } else if (character === '{') {
      depth += 1
    } else if (character === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1))
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

/** Extract the handoff document from a handoff context's text blocks. */
export function handoffDocumentText(content: any) {
  if (!Array.isArray(content)) return ''
  for (const block of content) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    const start = block.text.indexOf('{')
    if (start >= 0) {
      const parsed = leadingJsonObject(block.text, start)
      if (typeof parsed?.document === 'string') return parsed.document
    }
    if (block.text.trim().length > 0) return block.text
  }
  return ''
}

/**
 * Derive a concise title from a handoff document without another model call.
 * A specific document heading wins; the generic handoff title falls back to
 * the first clause of the user's goal.
 */
export function handoffTitleFromDocument(document: any) {
  if (typeof document !== 'string' || document.trim() === '') return ''
  const lines = document.split(/\r?\n/).map((line: any) => line.trim())
  const firstHeading = lines.find((line: any) => /^#\s+/.test(line))?.replace(/^#\s+/, '') ?? ''
  let candidate = ''
  const heading = inlinePlain(firstHeading)
  if (heading !== '' && !GENERIC_HEADINGS.test(heading)) {
    return clipUtf8(heading).replace(/[\s.,，。;；:：\-]+$/g, '').trim()
  } else {
    const goalIndex = lines.findIndex((line: any) => GOAL_HEADINGS.test(line))
    if (goalIndex >= 0) {
      for (let index = goalIndex + 1; index < lines.length; index += 1) {
        const line = lines[index]
        if (line === '') continue
        if (/^#{1,6}\s+/.test(line)) break
        candidate = inlinePlain(line.replace(/^[-*+]\s+/, ''))
        break
      }
    }
    if (candidate === '') {
      const body = lines.find((line: any) => line !== '' && !/^#{1,6}\s+/.test(line) && !/^[-=]{3,}$/.test(line))
      if (body !== undefined) candidate = inlinePlain(body.replace(/^[-*+]\s+/, ''))
    }
  }
  if (candidate === '') return ''
  const clause = candidate.split(CLAUSE_BREAKS)[0].trim()
  const title = clipUtf8(clause === '' ? candidate : clause)
  return title.replace(/[\s.,，。;；:：\-]+$/g, '').trim()
}

/** Title for a live `session/event` carrying a handoff as its first context. */
export function handoffTitleFromEvent(event: any) {
  if (event?.type !== 'user/message' || event.data?.source?.kind !== 'acp-handoff') return ''
  return handoffTitleFromDocument(handoffDocumentText(event.data.content))
}

/**
 * Subscribe to live session events and repair already-live handoff sessions.
 * Titles written here use the public rename API and are only applied when no
 * title exists yet, so explicit user renames are never overwritten.
 */
export function installHandoffTitles(ctx: any, warn: any = () => {}) {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['sessionTitle', 'sessions'], (child: any) => {
    if (typeof child.sessionTitle?.rename !== 'function'
      || typeof child.sessions?.list !== 'function'
      || typeof child.on !== 'function') return
    let disposed = false
    const applyTitle = (session: any, title: any) => {
      if (disposed || title === '' || child.sessions.get(session.id) !== session) return
      try {
        const current = child.sessionTitle.get(session)
        if (current !== undefined && !isLegacyMisreadTitle(current)) return
        child.sessionTitle.rename(session, title)
      } catch (error: any) {
        warn(`handoff title repair failed for ${session.id}`, error)
      }
    }
    const onEvent = (session: any, event: any) => {
      if (event?.type !== 'user/message' || event.data?.source?.kind !== 'acp-handoff') return
      const title = handoffTitleFromEvent(event)
      if (title === '') return
      Promise.resolve().then(() => applyTitle(session, title))
    }
    const off = child.on('session/event', onEvent)
    child.effect(() => () => {
      disposed = true
      if (typeof off === 'function') off()
    }, 'provider-accounts: handoff titles')
    const repairLive = async () => {
      for (const session of child.sessions.list()) {
        if (disposed) continue
        const current = child.sessionTitle.get(session)
        if (current !== undefined && !isLegacyMisreadTitle(current)) continue
        try {
          const events = await session.readEvents()
          const handoff = events.find((event: any) => event.type === 'user/message' && event.data?.source?.kind === 'acp-handoff')
          if (handoff !== undefined) applyTitle(session, handoffTitleFromEvent(handoff))
        } catch (error: any) {
          warn(`handoff title scan failed for ${session.id}`, error)
        }
      }
    }
    void Promise.resolve().then(repairLive)
  })
}
