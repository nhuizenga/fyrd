import { useState } from "react";
import { Alert, Button, SelectFieldSync, Text, Textarea } from "@servicetitan/anvil2";
import * as api from "../api";
import { MODEL_OPTIONS } from "../models";

export interface Launched {
  pendingId: string;
  name: string;
  model: string;
  summary: string;
}

/**
 * The top of the session list: a model and the owner's instructions, sent as a new controller. The launch runs in the
 * background; the list shows it as *starting…* until a poll lists the session. A refusal (the session cap's
 * "N/cap sessions live", a bad model) shows here, and the typed instructions stay.
 */
export function NewControllerForm({ defaultModel, onLaunched }: { defaultModel: string; onLaunched: (launch: Launched) => void }) {
  // Null until the owner picks one, so the persona's model can still arrive after the first render.
  const [picked, setPicked] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const model = picked ?? defaultModel;
  const options = model && !MODEL_OPTIONS.some((o) => o.id === model) ? [...MODEL_OPTIONS, { id: model, label: model }] : MODEL_OPTIONS;

  const send = async () => {
    const text = instructions.trim();
    if (!text || !model || sending) return;
    setSending(true);
    setError(null);
    try {
      const r = await api.launchController(model, text);
      setInstructions("");
      onLaunched({ pendingId: r.pendingId, name: r.name, model, summary: text.split("\n")[0].trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="new-controller" aria-labelledby="new-controller-h"
      onSubmit={(e) => { e.preventDefault(); void send(); }}
    >
      <Text variant="headline" el="h3" size="small" id="new-controller-h">New controller</Text>
      <SelectFieldSync
        label="Model"
        disableSearch
        disableClearButton
        options={options}
        value={options.find((o) => o.id === model) ?? null}
        onSelectedOptionChange={(o) => o && setPicked(String(o.id))}
      />
      <Textarea
        label="Instructions"
        rows={2}
        value={instructions}
        placeholder="What should this controller get done?"
        onChange={(e) => setInstructions(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); }
        }}
      />
      {error && <Alert status="danger" title={error} role="alert" />}
      <div>
        <Button type="submit" appearance="primary" size="small" aria-label="Send new controller"
          disabled={sending || !model || instructions.trim() === ""} aria-busy={sending}>
          {sending ? "Sending…" : "Send"}
        </Button>
      </div>
    </form>
  );
}

export default NewControllerForm;
