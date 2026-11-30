/** One `<agent-message from="...">` envelope found in a transcript message. */
export interface AgentMessage {
  /** Sender id from the `from` attribute; null when absent. */
  from: string | null;
  /** Visible label, e.g. "Subagent hand-back". */
  label: string;
  /** The report as markdown: fence, tags, harness preamble, indentation and `[harness: ...]` lines removed. */
  body: string;
}

export interface AgentMessageParse {
  messages: AgentMessage[];
  /** Text outside the envelopes that is not harness boilerplate (rendered as markdown); usually empty. */
  rest: string;
}

// An optional ``` fence around the envelope; `<\agent-message` / `<\/agent-message>` are tolerated as quoted.
const ENVELOPE =
  /(?:^[ \t]*```[\w-]*[ \t]*\r?\n)?[ \t]*<\\?agent-message(?:\s+from="([^"]*)")?\s*>([\s\S]*?)<[\\/]{1,2}agent-message\s*>[ \t]*(?:\r?\n[ \t]*```[ \t]*(?=\r?\n|$))?/gm;
const PREAMBLE = /^\s*\[Subagent hand-back\][^\n]*?The report follows:[ \t]*\r?\n?/;
const LEAD_IN = /^[ \t]*Another Claude session sent a message:[ \t]*$/gm;
const TRAILER = /^[ \t]*That [“"']other Claude session[”"'][^\n]*(?:\n(?![ \t]*\r?\n)[^\n]*)*/gm;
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

function parseOne(from: string | null, inner: string): AgentMessage | null {
  let body = inner;
  let label = "Agent message";
  if (PREAMBLE.test(body)) {
    body = body.replace(PREAMBLE, "");
    label = "Subagent hand-back";
  }
  body = dedent(body.replace(/^\s*\r?\n/, ""))
    .split("\n").filter((l) => !HARNESS_LINE.test(l)).join("\n").trim();
  if (!body) return null;
  if (from) label = label === "Agent message" ? `Agent ${from}` : `Subagent ${from} · hand-back`;
  return { from, label, body };
}

/**
 * Finds `<agent-message from="ID">` envelopes in a message. Null when there is none, or when one cannot be
 * read (unclosed, or empty after cleaning), so the caller falls back to the normal rendering.
 */
export function parseAgentMessages(text: string): AgentMessageParse | null {
  const messages: AgentMessage[] = [];
  const outside: string[] = [];
  let last = 0;
  for (const m of text.matchAll(ENVELOPE)) {
    const one = parseOne(m[1] ?? null, m[2]);
    if (!one) return null;
    messages.push(one);
    outside.push(text.slice(last, m.index));
    last = m.index + m[0].length;
  }
  if (messages.length === 0) return null;
  outside.push(text.slice(last));
  // An envelope left open after the last closed one means the text is not what we expect.
  if (/<\\?agent-message\b/.test(outside.join("\n"))) return null;
  const rest = outside.join("\n").replace(LEAD_IN, "").replace(TRAILER, "").replace(/\n{3,}/g, "\n\n").trim();
  return { messages, rest };
}
