import type { HubSessionView } from "./types";

export const OTHER_PERSONA = "other";

/** "research-lead" -> "Research lead". */
export const personaLabel = (persona: string) => {
  const t = persona.replace(/-/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "Other";
};

export const personaOf = (s: HubSessionView) => s.role?.trim() || OTHER_PERSONA;
