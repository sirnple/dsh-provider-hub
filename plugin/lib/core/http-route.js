const JSON_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
});
function jsonResponse(status, body, extraHeaders = {}) {
  const headers = { ...JSON_HEADERS, ...extraHeaders };
  return new Response(JSON.stringify(body ?? null), { status, headers });
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
function parseJsonObject(text) {
  if (text.trim().length === 0) return {};
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new SyntaxError(`readJsonBody: invalid JSON body (${messageOf(error)})`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("readJsonBody: JSON body must be an object");
  }
  return raw;
}
async function readJsonBody(request) {
  if (request === null || typeof request !== "object") {
    throw new TypeError("readJsonBody: unsupported request body");
  }
  const candidate = request;
  if (typeof candidate.text === "function") {
    return parseJsonObject(await candidate.text());
  }
  if (typeof candidate[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of candidate) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    }
    return parseJsonObject(Buffer.concat(chunks).toString("utf8"));
  }
  if (typeof candidate.json === "function") {
    let raw;
    try {
      raw = await candidate.json();
    } catch (error) {
      if (error instanceof SyntaxError && /unexpected end|empty|no content/i.test(error.message)) return {};
      throw new SyntaxError(`readJsonBody: invalid JSON body (${messageOf(error)})`);
    }
    if (raw === void 0) return {};
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new TypeError("readJsonBody: JSON body must be an object");
    }
    return raw;
  }
  throw new TypeError("readJsonBody: unsupported request body");
}
export {
  JSON_HEADERS,
  jsonResponse,
  readJsonBody
};
