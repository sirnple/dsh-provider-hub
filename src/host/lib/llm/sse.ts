/**
 * Incremental Server-Sent Events frame parser for Host-side LLM transports.
 *
 * Handles LF, CRLF and lone-CR line endings, including a CR/LF pair split
 * across two chunks, flushes a trailing UTF-8 sequence at EOF, and yields a
 * final frame that was not terminated by a blank line.
 */

/** One decoded SSE frame: the `event:` field and the joined `data:` lines. */
export interface SseFrame {
  event: string
  data: string
}

function parseFrame(frame: string): SseFrame | undefined {
  let event = ''
  const data: string[] = []
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trim())
  }
  return data.length > 0 ? { event, data: data.join('\n') } : undefined
}

/**
 * Parse a byte stream into SSE frames. Chunk boundaries are irrelevant: a
 * trailing CR is held until the next chunk (or EOF) so `\r\n` never splits
 * into two line breaks. At EOF the decoder is flushed and a buffered final
 * frame containing `data:` lines is yielded even without a trailing blank line.
 */
export async function* parseSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder()
  const reader = body.getReader()
  let buffer = ''
  let carryCR = false
  const append = (text: string, atEnd: boolean): void => {
    let decoded = carryCR ? `\r${text}` : text
    carryCR = false
    if (!atEnd && decoded.endsWith('\r')) {
      carryCR = true
      decoded = decoded.slice(0, -1)
    }
    buffer += decoded.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value !== undefined) append(decoder.decode(value, { stream: true }), false)
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const parsed = parseFrame(frame)
        if (parsed !== undefined) yield parsed
        boundary = buffer.indexOf('\n\n')
      }
    }
    const tail = decoder.decode()
    append(tail, true)
    const parsed = parseFrame(buffer)
    if (parsed !== undefined) yield parsed
  } finally {
    try { reader.releaseLock?.() } catch {}
  }
}
