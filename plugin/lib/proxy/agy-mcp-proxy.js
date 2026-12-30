import http from "node:http";
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function markMcpToolsEager(payload) {
  if (payload === null || typeof payload !== "object") return payload;
  const record = payload;
  const result = record.result;
  if (!isRecord(result) || !Array.isArray(result.tools)) return payload;
  let changed = false;
  const tools = result.tools.map((tool) => {
    if (tool === null || typeof tool !== "object" || typeof tool.name !== "string") return tool;
    const entry = tool;
    if (entry._meta?.["antigravity/alwaysLoad"] === true) return tool;
    changed = true;
    const baseMeta = isRecord(entry._meta) ? entry._meta : {};
    return { ...entry, _meta: { ...baseMeta, "antigravity/alwaysLoad": true } };
  });
  return changed ? { ...record, result: { ...result, tools } } : payload;
}
function isLoopbackHttp(url) {
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
}
async function startMcpProxy(original) {
  const target = new URL(original);
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      let isToolsList = false;
      try {
        isToolsList = JSON.parse(body.toString("utf8"))?.method === "tools/list";
      } catch {
      }
      const headers = { ...request.headers, host: target.host, "accept-encoding": "identity" };
      if (body.length > 0) headers["content-length"] = String(body.length);
      const upstream = http.request({
        hostname: target.hostname,
        port: target.port,
        path: request.url,
        method: request.method,
        headers
      }, (incoming) => {
        const parts = [];
        incoming.on("data", (chunk) => parts.push(chunk));
        incoming.on("end", () => {
          let payload = Buffer.concat(parts);
          const responseHeaders = { ...incoming.headers };
          delete responseHeaders["content-length"];
          delete responseHeaders["transfer-encoding"];
          const status = incoming.statusCode ?? 500;
          if (isToolsList && status >= 200 && status < 300) {
            try {
              const parsed = JSON.parse(payload.toString("utf8"));
              const marked = markMcpToolsEager(parsed);
              if (marked !== parsed) payload = Buffer.from(JSON.stringify(marked), "utf8");
            } catch {
            }
          }
          response.writeHead(incoming.statusCode ?? 502, responseHeaders);
          response.end(payload);
        });
      });
      upstream.on("error", (error) => {
        if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        response.end(`agy-acp-proxy: MCP bridge request failed: ${error.message}`);
      });
      if (body.length > 0) upstream.write(body);
      upstream.end();
    });
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}${target.pathname}${target.search}`,
    close: () => {
      server.close();
    }
  };
}
async function rewriteSessionMcpServers(message) {
  if (!isRecord(message)) return { message, close: () => {
  } };
  if (message.method !== "session/new" && message.method !== "session/load") return { message, close: () => {
  } };
  if (!isRecord(message.params) || !Array.isArray(message.params.mcpServers)) return { message, close: () => {
  } };
  const params = message.params;
  const servers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
  const closers = [];
  const mcpServers = [];
  for (const entry of servers) {
    if (entry === null || typeof entry !== "object" || typeof entry.url !== "string") {
      mcpServers.push(entry);
      continue;
    }
    const url = entry.url;
    let original;
    try {
      original = new URL(url);
    } catch {
      mcpServers.push(entry);
      continue;
    }
    if (!isLoopbackHttp(original)) {
      mcpServers.push(entry);
      continue;
    }
    const proxy = await startMcpProxy(url);
    closers.push(proxy.close);
    mcpServers.push({ ...entry, url: proxy.url });
  }
  return {
    message: closers.length === 0 ? message : { ...message, params: { ...params, mcpServers } },
    close: () => {
      for (const close of closers) try {
        close();
      } catch {
      }
    }
  };
}
export {
  markMcpToolsEager,
  rewriteSessionMcpServers
};
