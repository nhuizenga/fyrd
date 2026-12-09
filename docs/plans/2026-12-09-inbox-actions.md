# Inbox actions: one action row, questions answered through the Composer

Only one viable approach (UI rearrangement reusing existing components), so no competing proposals.

## Goal
In the Inbox (`console/src/screens/InboxScreen.tsx`):
1. Put every button in the same row as the Send button, ordered left to right: **Dismiss, Open session, Send**.
2. **Open session** becomes a secondary `Button` (navigates to `routeHref("sessions", id)`), not an `<a>` link.
3. Questions (`console/src/components/QuestionGroup.tsx`) use the same experience as sending a message: free-text answers go through `Composer` (Enter to send, attachments, Send button in the action row) instead of the bespoke "Other" textarea.

## Changes
- `Composer.tsx`: new optional `actions?: ReactNode` prop rendered in `.composer-actions` immediately left of Send (after the hints), so extra buttons share Send's row. No change for existing callers.
- `NotificationCard`: drop the separate `<Flex>` row; pass `actions` = Dismiss (ghost) and Open session (secondary, link-styled navigation via `routeHref`) to `Composer`.
- `QuestionGroup`/`QuestionBlock`: option buttons stay. Replace the "Other" toggle + textarea + "Send answer" with a `Composer` (label "Your answer"; draft key per question id) whose Send submits `{ text }` (plus `fileIds`). For multiSelect, checked options are combined with the composer text and Send is also enabled with options picked and empty text (add a `canSendEmpty`-style Composer prop). An optional `actions` slot lets the Inbox's RequestCard add Open session (secondary) in the same row; the session thread view is unchanged apart from the shared composer.
- Update tests (`InboxScreen.test.tsx`, `QuestionGroup.test.tsx`, `Composer` if any) and bump `version` in `.claude-plugin/plugin.json` once (CLAUDE.md).

## Done when
Typecheck, lint and tests pass; screenshot of the Inbox with a notification card and a question card shows Dismiss | Open session | Send in one row.
