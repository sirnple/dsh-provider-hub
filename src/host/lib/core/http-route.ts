/**
 * Small JSON HTTP helpers for host routes. No third-party dependencies.
 */

/** Default headers for a JSON response body. */
export const JSON_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

/** Build a standard JSON `Response` with `JSON_HEADERS` plus caller headers. */
export function jsonResponse(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  const headers: Record<string, string> = { ...JSON_HEADERS, ...extraHeaders }
  return new Response(JSON.stringify(body ?? null), { status, headers })
}

export interface JsonBodyRequestObject {
  json?: () => Promise<unknown>
  text?: () => Promise<string>
}

export type JsonBodyRequest = JsonBodyRequestObject | AsyncIterable<Buffer | string>

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseJsonObject(text: string): Record<string, unknown> {
  if (text.trim().length === 0) return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new SyntaxError(`readJsonBody: invalid JSON body (${messageOf(error)})`)
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('readJsonBody: JSON body must be an object')
  }
  return raw as Record<string, unknown>
}

/**
 * Read and parse a JSON object request body. An empty body yields `{}`.
 * Invalid JSON throws `SyntaxError`; a non-object JSON value throws `TypeError`.
 */
export async function readJsonBody(request: JsonBodyRequest): Promise<Record<string, unknown>> {
  if (request === null || typeof request !== 'object') {
    throw new TypeError('readJsonBody: unsupported request body')
  }
  const candidate = request as JsonBodyRequestObject & AsyncIterable<Buffer | string>
  if (typeof candidate.text === 'function') {
    return parseJsonObject(await candidate.text())
  }
  if (typeof candidate[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = []
    for await (const chunk of candidate) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
    }
    return parseJsonObject(Buffer.concat(chunks).toString('utf8'))
  }
  if (typeof candidate.json === 'function') {
    let raw: unknown
    try {
      raw = await candidate.json()
    } catch (error) {
      if (error instanceof SyntaxError && /unexpected end|empty|no content/i.test(error.message)) return {}
      throw new SyntaxError(`readJsonBody: invalid JSON body (${messageOf(error)})`)
    }
    if (raw === undefined) return {}
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError('readJsonBody: JSON body must be an object')
    }
    return raw as Record<string, unknown>
  }
  throw new TypeError('readJsonBody: unsupported request body')
}
