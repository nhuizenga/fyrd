/** One `<agent-message from="...">` envelope found in a transcript message. */
export interface AgentMessage {
  /** Sender id from the `from` attribute; null when absent. */
  from: string | null;
  /** Visible label, always saying it is another Claude session and not the user, e.g. "Subagent report · ID (another Claude session, not from you)". */
  label: string;
  /** The report as markdown: tags, harness preamble, indentation and `[harness: ...]` lines removed. */
  body: string;
}

export interface AgentMessageParse {
  messages: AgentMessage[];
}

// Pieces of the harness shape, matched in order from the start of the whole message (sticky, so nothing is skipped).
const LEAD_IN = /[ \t]*Another Claude session sent a message:[ \t]*\r?\n/y;
const FENCE_OPEN = /[ \t]*```[\w-]*[ \t]*\r?\n/y;
const FENCE_CLOSE = /[ \t]*```[ \t]*(?=\r?\n|$)/y;
// `<\agent-message` / `<\/agent-message>` are tolerated as quoted.
const ENVELOPE = /[ \t]*<\\?agent-message(?:\s+from="([^"]*)")?\s*>([\s\S]*?)<[\\/]{1,2}agent-message\s*>[ \t]*/y;
const TRAILER = /[ \t]*That [\u201c"']other Claude session[\u201d"'][^\n]*(?:\n(?![ \t]*\r?\n)[^\n]*)*/y;
const WS = /\s*/y;
const PREAMBLE = /^\s*\[Subagent hand-back\][^\n]*?The report follows:[ \t]*\r?\n?/;
const HARNESS_LINE = /^\[harness: .*\]\s*$/;

/** Removes the indentation every non-blank line shares (the harness indents report lines by 2 spaces). */
export function dedent(text: string): string {
  const lines = text.split(/\r?\n/);
  let min = Infinity;
  for (const l of lines) {
    if (l.trim() === "") continue;
    min = Math.min(min, /^[ \t]*/.exec(l)![0].length);
  }
  if (!Number.isFinite(min) || min === 0) return text;
  return lines.map((l) => l.slice(Math.min(min, /^[ \t]*/.exec(l)![0].length))).join("\n");
}

const NOT_YOU = "another Claude session, not from you";

function parseOne(from: string | null, inner: string): AgentMessage | null {
  let body = inner;
  let kind = "Agent message";
  if (PREAMBLE.test(body)) {
    body = body.replace(PREAMBLE, "");
    kind = "Subagent report";
  }
  body = dedent(body.replace(/^\s*\r?\n/, ""))
    .split("\n").filter((l) => !HARNESS_LINE.test(l)).join("\n").trim();
  if (!body) return null;
  return { from, label: `${kind}${from ? ` \u00b7 ${from}` : ""} (${NOT_YOU})`, body };
}

function at(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos;
  return re.exec(text);
}

/**
 * Reads a message as an agent message only when the whole message has the harness shape: an optional lead-in
 * line, an optional ``` fence, one or more `<agent-message from="ID">` envelopes, the closing fence, an optional
 * trailer paragraph, and nothing else but whitespace. Anything else (prose around a tag, a quoted or mid-sentence
 * tag, an unclosed or empty envelope) is null, so the caller renders the message as before.
 */
export function parseAgentMessages(text: string): AgentMessageParse | null {
  let pos = at(WS, text, 0)![0].length;
  const lead = at(LEAD_IN, text, pos);
  if (lead) pos += lead[0].length;
  const fence = at(FENCE_OPEN, text, pos);
  if (fence) pos += fence[0].length;
  const messages: AgentMessage[] = [];
  for (;;) {
    pos += at(WS, text, pos)![0].length;
    const m = at(ENVELOPE, text, pos);
    if (!m) break;
    if (/<\\?agent-message\b/.test(m[2])) return null;
    const one = parseOne(m[1] ?? null, m[2]);
    if (!one) return null;
    messages.push(one);
    pos += m[0].length;
  }
  if (messages.length === 0) return null;
  pos += at(WS, text, pos)![0].length;
  if (fence) {
    const close = at(FENCE_CLOSE, text, pos);
    if (!close) return null;
    pos += close[0].length;
    pos += at(WS, text, pos)![0].length;
  }
  const trailer = at(TRAILER, text, pos);
  if (trailer) pos += trailer[0].length;
  return text.slice(pos).trim() === "" ? { messages } : null;
}
