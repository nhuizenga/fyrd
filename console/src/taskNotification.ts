/** A `<task-notification>` block found in a transcript message, with the original text kept. */
export interface TaskNotification {
  raw: string;
  line: string;
}

export type NotificationSegment = { kind: "text"; text: string } | ({ kind: "notification" } & TaskNotification);

const BLOCK = /<task-notification>[\s\S]*?<\/task-notification>/g;

function field(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
  const v = m?.[1]?.trim();
  return v ? v : null;
}

function count(block: string, tag: string): number | null {
  const v = field(block, tag);
  return v !== null && /^\d+$/.test(v) ? Number(v) : null;
}

/** One compact line for a notification block: its summary plus `(duration ms, N tool uses)`. */
export function compactTaskNotification(block: string): string {
  const status = field(block, "status");
  const summary = field(block, "summary");
  let line = summary ?? (status ? `Agent ${status}` : `Agent ${field(block, "task-id") ?? "task"} notification`);
  if (status && status !== "completed" && summary && !summary.toLowerCase().includes(status.toLowerCase())) {
    line += ` [${status === "killed" || status === "cancelled" ? "stopped" : status}]`;
  }
  const usage = field(block, "usage") ?? "";
  const toolUses = count(usage, "tool_uses");
  const durationMs = count(usage, "duration_ms");
  const parts: string[] = [];
  if (durationMs !== null) parts.push(`${durationMs} ms`);
  if (toolUses !== null) parts.push(`${toolUses} tool ${toolUses === 1 ? "use" : "uses"}`);
  return parts.length > 0 ? `${line} (${parts.join(", ")})` : line;
}

/** Splits a message into text and notification segments; null when it holds no notification block. */
export function splitTaskNotifications(text: string): NotificationSegment[] | null {
  const segments: NotificationSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(BLOCK)) {
    const before = text.slice(last, m.index);
    if (before.trim()) segments.push({ kind: "text", text: before });
    segments.push({ kind: "notification", raw: m[0], line: compactTaskNotification(m[0]) });
    last = m.index + m[0].length;
  }
  if (segments.length === 0) return null;
  const rest = text.slice(last);
  if (rest.trim()) segments.push({ kind: "text", text: rest });
  return segments;
}
