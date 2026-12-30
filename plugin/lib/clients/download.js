import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentClientError,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  MAX_DOWNLOAD_BYTES,
  MAX_REDIRECTS,
  fail
} from "./catalog.js";
function resolveAgentClientsUserAgent() {
  try {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"));
    const version = typeof pkg?.version === "string" ? pkg.version.trim() : "";
    if (version.length > 0) return `dsh-provider-hub-agent-clients/${version}`;
  } catch {
  }
  return "dsh-provider-hub-agent-clients/0.0.0";
}
const AGENT_CLIENTS_USER_AGENT = resolveAgentClientsUserAgent();
const OFFICIAL_REDIRECT_HOSTS = Object.freeze({
  "github.com": Object.freeze([
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com"
  ]),
  "www.github.com": Object.freeze([
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com"
  ])
});
function readHeader(headers, name) {
  if (headers === void 0 || headers === null) return "";
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return value === null || value === void 0 ? "" : String(value);
  }
  const wanted = String(name).toLowerCase();
  if (typeof headers === "object") {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === wanted && value !== void 0 && value !== null) return String(Array.isArray(value) ? value[0] : value);
    }
  }
  return "";
}
function allowedDownloadHosts(archiveUrl) {
  try {
    const host = new URL(String(archiveUrl)).hostname.toLowerCase();
    const hosts = /* @__PURE__ */ new Set([host]);
    for (const extra of OFFICIAL_REDIRECT_HOSTS[host] ?? []) hosts.add(extra);
    return [...hosts];
  } catch {
    return [];
  }
}
function validateDownloadUrl(url, { allowTestHttp = false, allowedHosts = [] } = {}) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw fail(400, "UNSAFE_DOWNLOAD_URL", `\u4E0B\u8F7D\u5730\u5740\u65E0\u6548\uFF1A${String(url)}`);
  }
  const protocol = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  if (allowTestHttp) {
    if (protocol !== "http:" && protocol !== "https:") throw fail(400, "UNSAFE_DOWNLOAD_URL", `\u6D4B\u8BD5\u6A21\u5F0F\u4EC5\u5141\u8BB8 http:/https: \u4E0B\u8F7D\u5730\u5740\uFF0C\u6536\u5230\uFF1A${protocol}`);
    return parsed.toString();
  }
  if (protocol !== "https:") throw fail(400, "UNSAFE_DOWNLOAD_URL", `\u4E0B\u8F7D\u5730\u5740\u5FC5\u987B\u4F7F\u7528 https:\uFF0C\u6536\u5230\uFF1A${protocol}//${host}`);
  if (parsed.username.length > 0 || parsed.password.length > 0) throw fail(400, "UNSAFE_DOWNLOAD_URL", "\u4E0B\u8F7D\u5730\u5740\u4E0D\u5141\u8BB8\u643A\u5E26\u51ED\u636E\u3002");
  const list = Array.isArray(allowedHosts) ? allowedHosts.map((item) => String(item).toLowerCase()) : [];
  if (!list.includes(host)) throw fail(400, "UNSAFE_DOWNLOAD_URL", `\u4E0B\u8F7D\u4E3B\u673A ${host} \u4E0D\u5728\u5B98\u65B9\u5206\u53D1\u6E90\u767D\u540D\u5355\u5185\uFF08${list.join(", ") || "\u7A7A"}\uFF09\u3002`);
  return parsed.toString();
}
function raceWithAbort(promise, signal, abortError) {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      rejectPromise(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then((value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolvePromise(value);
    }, (error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      rejectPromise(error);
    });
  });
}
async function consumeResponseBody(response, writeChunk, signal, abortError) {
  const body = response?.body;
  if (body === void 0 || body === null) {
    if (typeof response?.arrayBuffer === "function") {
      writeChunk(new Uint8Array(await response.arrayBuffer()));
      return;
    }
    if (typeof response?.text === "function") {
      writeChunk(Buffer.from(await response.text(), "utf8"));
      return;
    }
    return;
  }
  if (typeof body.getReader === "function") {
    const reader = body.getReader();
    const onAbort = () => {
      try {
        reader.cancel().catch(() => {
        });
      } catch {
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (; ; ) {
        if (signal.aborted) throw abortError();
        const { done, value } = await raceWithAbort(reader.read(), signal, abortError);
        if (done) break;
        if (value !== void 0) writeChunk(value);
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      try {
        reader.releaseLock?.();
      } catch {
      }
    }
    return;
  }
  if (typeof body[Symbol.asyncIterator] === "function") {
    const iterator = body[Symbol.asyncIterator]();
    const onAbort = () => {
      try {
        iterator.return?.();
      } catch {
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (; ; ) {
        if (signal.aborted) throw abortError();
        const { done, value } = await raceWithAbort(iterator.next(), signal, abortError);
        if (done) break;
        if (value !== void 0) writeChunk(value);
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    return;
  }
  if (typeof body.on === "function") {
    await new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const failOnce = (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        rejectPromise(error);
      };
      const onAbort = () => {
        try {
          body.destroy?.();
        } catch {
        }
        ;
        failOnce(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      body.on("data", (chunk) => {
        if (settled) return;
        if (signal.aborted) {
          failOnce(abortError());
          return;
        }
        try {
          writeChunk(chunk);
        } catch (error) {
          failOnce(error);
        }
      });
      body.on("end", () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolvePromise();
      });
      body.on("error", (error) => failOnce(error));
      if (signal.aborted) onAbort();
    });
    return;
  }
  if (typeof body.arrayBuffer === "function") {
    writeChunk(new Uint8Array(await body.arrayBuffer()));
    return;
  }
  if (body instanceof Uint8Array) {
    writeChunk(body);
    return;
  }
  throw fail(502, "DOWNLOAD_FAILED", "\u65E0\u6CD5\u8BFB\u53D6\u4E0B\u8F7D\u54CD\u5E94\u6D41\u3002");
}
async function downloadOfficialFile({
  url,
  destPath,
  allowedHosts = [],
  fetchImpl = globalThis.fetch,
  allowTestHttp = false,
  maxBytes = MAX_DOWNLOAD_BYTES,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  maxRedirects = MAX_REDIRECTS,
  signal,
  onProgress,
  headers
} = {}) {
  if (typeof fetchImpl !== "function") throw fail(500, "FETCH_UNAVAILABLE", "\u5F53\u524D\u8FD0\u884C\u73AF\u5883\u6CA1\u6709\u53EF\u7528\u7684 fetch \u5B9E\u73B0\uFF0C\u65E0\u6CD5\u4E0B\u8F7D\u5B98\u65B9\u5BA2\u6237\u7AEF\u3002");
  let currentUrl = validateDownloadUrl(url, { allowTestHttp, allowedHosts });
  const controller = new AbortController();
  const externalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", externalAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, Number(timeoutMs) || DEFAULT_DOWNLOAD_TIMEOUT_MS));
  const abortError = () => timedOut ? fail(504, "DOWNLOAD_TIMEOUT", `\u4E0B\u8F7D\u8D85\u65F6\uFF08${timeoutMs} ms\uFF09\uFF1A${currentUrl}`) : fail(499, "CANCELLED", "\u4EFB\u52A1\u5DF2\u53D6\u6D88");
  let fd;
  try {
    let response;
    for (let hop = 0; ; hop += 1) {
      if (controller.signal.aborted) throw abortError();
      let pending;
      try {
        pending = fetchImpl(currentUrl, {
          redirect: "manual",
          signal: controller.signal,
          headers: { "user-agent": AGENT_CLIENTS_USER_AGENT, ...headers ?? {} }
        });
      } catch (error) {
        if (controller.signal.aborted) throw abortError();
        throw fail(502, "DOWNLOAD_FAILED", `\u4E0B\u8F7D\u5931\u8D25\uFF1A${String(error?.message ?? error).slice(0, 300)}`);
      }
      try {
        response = await raceWithAbort(Promise.resolve(pending), controller.signal, abortError);
      } catch (error) {
        if (error instanceof AgentClientError) throw error;
        if (controller.signal.aborted) throw abortError();
        throw fail(502, "DOWNLOAD_FAILED", `\u4E0B\u8F7D\u5931\u8D25\uFF1A${String(error?.message ?? error).slice(0, 300)}`);
      }
      const status2 = Number(response?.status ?? 0);
      if (status2 === 301 || status2 === 302 || status2 === 303 || status2 === 307 || status2 === 308) {
        const location = readHeader(response?.headers, "location");
        if (location.length === 0) throw fail(502, "BAD_REDIRECT", `HTTP ${status2} \u91CD\u5B9A\u5411\u7F3A\u5C11 Location\uFF1A${currentUrl}`);
        if (hop >= maxRedirects) throw fail(502, "TOO_MANY_REDIRECTS", `\u4E0B\u8F7D\u91CD\u5B9A\u5411\u6B21\u6570\u8D85\u8FC7\u4E0A\u9650 ${maxRedirects}\uFF1A${currentUrl}`);
        let next;
        try {
          next = new URL(location, currentUrl).toString();
        } catch {
          throw fail(502, "BAD_REDIRECT", `\u91CD\u5B9A\u5411\u5730\u5740\u65E0\u6548\uFF1A${location}`);
        }
        currentUrl = validateDownloadUrl(next, { allowTestHttp, allowedHosts });
        continue;
      }
      break;
    }
    const status = Number(response?.status ?? 0);
    if (status < 200 || status >= 300) throw fail(502, "DOWNLOAD_HTTP_ERROR", `\u4E0B\u8F7D\u5931\u8D25\uFF1AHTTP ${status} ${currentUrl}`);
    const contentLength = Number(readHeader(response?.headers, "content-length"));
    const declaredTotal = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;
    if (declaredTotal > maxBytes) throw fail(413, "DOWNLOAD_TOO_LARGE", `\u4E0B\u8F7D\u4F53\u79EF ${declaredTotal} \u5B57\u8282\u8D85\u8FC7\u4E0A\u9650 ${maxBytes} \u5B57\u8282\uFF1A${currentUrl}`);
    const hash = createHash("sha256");
    const hash512 = createHash("sha512");
    let bytes = 0;
    if (typeof destPath === "string" && destPath.length > 0) {
      mkdirSync(dirname(destPath), { recursive: true });
      fd = openSync(destPath, "w");
    }
    const writeChunk = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > maxBytes) throw fail(413, "DOWNLOAD_TOO_LARGE", `\u4E0B\u8F7D\u4F53\u79EF\u8D85\u8FC7\u4E0A\u9650 ${maxBytes} \u5B57\u8282\uFF1A${currentUrl}`);
      hash.update(buffer);
      hash512.update(buffer);
      if (fd !== void 0) writeSync(fd, buffer);
      if (typeof onProgress === "function") {
        onProgress({
          bytesDownloaded: bytes,
          totalBytes: declaredTotal,
          percent: declaredTotal > 0 ? Math.min(100, Math.round(bytes / declaredTotal * 1e4) / 100) : 0
        });
      }
    };
    try {
      await consumeResponseBody(response, writeChunk, controller.signal, abortError);
    } catch (error) {
      if (error instanceof AgentClientError) throw error;
      if (controller.signal.aborted) throw abortError();
      throw fail(502, "DOWNLOAD_FAILED", `\u8BFB\u53D6\u4E0B\u8F7D\u6570\u636E\u5931\u8D25\uFF1A${String(error?.message ?? error).slice(0, 300)}`);
    }
    if (fd !== void 0) {
      closeSync(fd);
      fd = void 0;
    }
    if (typeof onProgress === "function") {
      onProgress({ bytesDownloaded: bytes, totalBytes: declaredTotal > 0 ? declaredTotal : bytes, percent: 100 });
    }
    return { sha256: hash.digest("hex"), sha512: hash512.digest("hex"), bytes, totalBytes: declaredTotal > 0 ? declaredTotal : bytes, finalUrl: currentUrl };
  } catch (error) {
    if (fd !== void 0) {
      try {
        closeSync(fd);
      } catch {
      }
    }
    if (typeof destPath === "string" && destPath.length > 0) {
      try {
        rmSync(destPath, { force: true });
      } catch {
      }
    }
    if (error instanceof AgentClientError) throw error;
    if (controller.signal.aborted) throw abortError();
    throw fail(502, "DOWNLOAD_FAILED", `\u4E0B\u8F7D\u5931\u8D25\uFF1A${String(error?.message ?? error).slice(0, 300)}`);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", externalAbort);
  }
}
export {
  AGENT_CLIENTS_USER_AGENT,
  allowedDownloadHosts,
  downloadOfficialFile,
  validateDownloadUrl
};
