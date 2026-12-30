function parseFrame(frame) {
  let event = "";
  const data = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trim());
  }
  return data.length > 0 ? { event, data: data.join("\n") } : void 0;
}
async function* parseSseFrames(body) {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let carryCR = false;
  const append = (text, atEnd) => {
    let decoded = carryCR ? `\r${text}` : text;
    carryCR = false;
    if (!atEnd && decoded.endsWith("\r")) {
      carryCR = true;
      decoded = decoded.slice(0, -1);
    }
    buffer += decoded.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  };
  try {
    for (; ; ) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value !== void 0) append(decoder.decode(value, { stream: true }), false);
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed2 = parseFrame(frame);
        if (parsed2 !== void 0) yield parsed2;
        boundary = buffer.indexOf("\n\n");
      }
    }
    const tail = decoder.decode();
    append(tail, true);
    const parsed = parseFrame(buffer);
    if (parsed !== void 0) yield parsed;
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
    }
  }
}
export {
  parseSseFrames
};
