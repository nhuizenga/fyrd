import { useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, Text } from "@servicetitan/anvil2";
import * as api from "../api";
import Composer from "./Composer";
import type { HubQuestion } from "../types";

type OnChanged = () => void | Promise<void>;

interface QuestionProps {
  q: HubQuestion;
  onAnswered: (waitingFor: number | null) => void;
  onChanged: OnChanged;
  actions?: ReactNode;
}

function QuestionBlock({ q, onAnswered, onChanged, actions }: QuestionProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (body: { choice?: string; text?: string; fileIds?: string[] }) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.answerQuestion(q.id, body);
      onAnswered(res?.waitingFor ?? null);
      await onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // Free text goes through the same Composer as a message to a session: Enter sends, files attach, Send sits in the action row.
  const sendText = (text: string, fileIds: string[]) => {
    const answer = q.multiSelect ? [...picked, ...(text ? [text] : [])].join(", ") : text;
    return send(fileIds.length ? { text: answer, fileIds } : { text: answer });
  };

  const hasDescriptions = !!q.descriptions?.some(Boolean);
  const stale = error !== null && /no longer waiting/i.test(error);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <Text variant="headline" el="h3" size="small">{q.question}</Text>
      {q.multiSelect ? (
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          <legend style={{ position: "absolute", left: -9999 }}>Options</legend>
          {q.options.map((o, i) => (
            <Checkbox
              key={o}
              label={o}
              description={q.descriptions?.[i] || undefined}
              checked={picked.includes(o)}
              onChange={(e) => setPicked(e.target.checked ? [...picked, o] : picked.filter((p) => p !== o))}
            />
          ))}
        </fieldset>
      ) : (
        // Options with descriptions are stacked, one per line, each description right under its button, so the buttons
        // stay a recognisable list; with none they remain the compact wrapped row.
        <div className="question-options" data-described={hasDescriptions || undefined}>
          {q.options.map((o, i) => {
            const description = q.descriptions?.[i];
            const button = <Button key={o} appearance="secondary" disabled={busy} onClick={() => void send({ choice: o })}>{o}</Button>;
            return description ? (
              <div key={o} className="question-option">
                {button}
                <Text subdued size="small">{description}</Text>
              </div>
            ) : button;
          })}
        </div>
      )}
      <Composer
        sessionId={q.id}
        sending={busy}
        blocked={null}
        height={72}
        label="Your answer"
        canSendEmpty={q.multiSelect && picked.length > 0}
        actions={actions}
        onSend={sendText}
      />
      {error && (
        <Alert status="danger" title={error} role="alert">
          {stale && <a href={`https://claude.ai/code/${q.sessionId}`} target="_blank" rel="noreferrer">Open in claude.ai</a>}
        </Alert>
      )}
    </div>
  );
}

/** The pending questions of one AskUserQuestion request, answerable with buttons or a typed answer. `actions` are extra buttons for the first open question's action row, left of Send. Used by the Inbox and the session thread. */
export default function QuestionGroup({ group, onChanged, actions }: { group: HubQuestion[]; onChanged: OnChanged; actions?: ReactNode }) {
  const [answered, setAnswered] = useState<string[]>([]);
  const [waitingFor, setWaitingFor] = useState<number | null>(null);
  const open = group.filter((q) => !answered.includes(q.id));
  return (
    <>
      {open.map((q, i) => (
        <QuestionBlock
          key={q.id}
          q={q}
          actions={i === 0 ? actions : undefined}
          onChanged={onChanged}
          onAnswered={(w) => {
            setAnswered((a) => [...a, q.id]);
            setWaitingFor(w);
          }}
        />
      ))}
      {waitingFor !== null && open.length > 0 && (
        <Text subdued>Answer the remaining {waitingFor} question(s) to send.</Text>
      )}
    </>
  );
}
