import { Spinner, Text } from "@servicetitan/anvil2";
import { parseAgentMessages } from "../agentMessage";
import { splitTaskNotifications } from "../taskNotification";
import { fullTime, relativeTime } from "../time";
import type { HubQuestion, TranscriptItem } from "../types";
import CopyButton from "./CopyButton";
import Markdown from "./Markdown";
import QuestionGroup from "./QuestionGroup";

export const OLD_MESSAGE_MS = 60 * 60 * 1000;

/** Small timestamp for a message more than 60 minutes old; nothing for a newer or undated one. */
export function MessageTime({ at, now = Date.now() }: { at?: string | null; now?: number }) {
  const t = at ? new Date(at).getTime() : NaN;
  if (!Number.isFinite(t) || now - t <= OLD_MESSAGE_MS) return null;
  return <time className="msg-time" dateTime={at!} title={fullTime(at)}>{relativeTime(at, now)}</time>;
}

/** One transcript item as a chat bubble; a still-pending question gets its answer buttons. */
export default function ThreadItem({ item, pending, onChanged }: {
  item: TranscriptItem; pending: HubQuestion[]; onChanged: () => void | Promise<void>;
}) {
  if (item.kind === "progress") {
    return (
      <div className="msg msg-agent msg-progress">
        <div className="msg-progress-head">
          <Spinner size="small" role="status" aria-label="In progress" />
          <span>{item.status || "Working…"}</span>
        </div>
        {item.detail && <pre className="msg-progress-detail">{item.detail}</pre>}
        {item.workers && item.workers.length > 0 && (
          <ul className="msg-progress-workers" aria-label="Running workers">
            {item.workers.map((w) => (
              <li key={w.id}><strong>{w.description}</strong>{w.line && <span> · {w.line}</span>}</li>
            ))}
          </ul>
        )}
        {item.text && <Markdown text={item.text} />}
      </div>
    );
  }
  if (item.kind === "worker") {
    return (
      <div className="msg msg-agent msg-worker">
        <span className="msg-worker-label">Worker started</span> <strong>{item.text}</strong>
        {item.detail && <span className="msg-worker-type"> · {item.detail}</span>}
      </div>
    );
  }
  if (item.kind === "worker-result") {
    return (
      <details className="msg msg-agent msg-worker-result">
        <summary>Worker result{item.status ? ` (${item.status})` : ""}</summary>
        <Markdown text={item.text} />
      </details>
    );
  }
  if (item.kind === "question") {
    if (pending.length > 0) {
      return (
        <section className="msg msg-agent msg-question" aria-label="Question waiting for you">
          <QuestionGroup group={pending} onChanged={onChanged} />
        </section>
      );
    }
    return (
      <div className="msg msg-agent msg-question">
        {(item.questions ?? []).map((q) => (
          <div key={q.question}>
            <Text variant="headline" el="h4" size="small">{q.question}</Text>
            <ul className="msg-options">{q.options.map((o) => <li key={o.label}>
              {o.label}
              {o.description && <div className="msg-option-description">{o.description}</div>}
            </li>)}</ul>
          </div>
        ))}
      </div>
    );
  }
  const agent = item.role === "user" ? parseAgentMessages(item.text) : null;
  if (agent) {
    return (
      <div className="msg msg-agent msg-agent-message">
        <MessageTime at={item.at} />
        {agent.messages.map((m, i) => (
          <section key={i} aria-label={m.label}>
            <div className="msg-agent-label">{m.label}</div>
            <Markdown text={m.body} />
          </section>
        ))}
        <details className="msg-task-notification">
          <summary>Original message</summary>
          <pre>{item.text}</pre>
        </details>
        <CopyButton text={item.text} />
      </div>
    );
  }
  const segments = splitTaskNotifications(item.text);
  return (
    <div className={item.role === "user" ? "msg msg-user" : "msg msg-agent"}>
      <MessageTime at={item.at} />
      {segments ? segments.map((seg, i) => seg.kind === "text" ? <Markdown key={i} text={seg.text} /> : (
        <details key={i} className="msg-task-notification">
          <summary>{seg.line}</summary>
          <pre>{seg.raw}</pre>
        </details>
      )) : <Markdown text={item.text} />}
      <CopyButton text={item.text} />
    </div>
  );
}
