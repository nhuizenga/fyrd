# Cloud sessions: file uploads and /clear (web UI API)

Observed 2026-10-31 by capturing the claude.ai/code web UI's network calls while attaching a file to a prompt. None of this is documented by Anthropic and it can change in any release. Treat it the same as the `/v1/sessions` API in `docs/superpowers/specs/2026-10-29-fyrd-design.md` §11.

Probe session: `session_01SQSYWbrVCMTrhvEbp4oAF9` (title "Fyrd upload probe", Default environment, no repo).

## Summary

A file reaches a cloud session in two calls:

1. Upload the file to claude.ai, which returns a `file_uuid`.
2. Send a user event that lists the `file_uuid` in `file_attachments`.

The session's container gets the file under `/root/.claude/uploads/`, and Claude reads it from there.

Attaching a file in the UI makes no network call. The upload happens when the prompt is sent.

## 1. Upload (the claude.ai web capture, historical: not used by Fyrd)

`POST https://claude.ai/api/<orgUuid>/upload`

- Body: `multipart/form-data` with one field, `file` (the browser sent `text/markdown` for a `.md` file).
- Auth: the browser sends its claude.ai cookies. In the owner's live run (2026-12-03) the Claude Code OAuth bearer token got HTTP 403 here, and an owner-supplied cookie worked and the session read the file. **Fyrd does not use this route** (it was removed on 2026-12-03); this section is a historical capture. Fyrd uploads through the OAuth route below.
- Response (200):

```json
{
  "success": true,
  "file_uuid": "21beca2f-c440-4659-990f-a1eb46f3472b",
  "uuid": "21beca2f-c440-4659-990f-a1eb46f3472b",
  "file_name": "controller.md",
  "file_kind": "blob",
  "media_type": "text/markdown",
  "size_bytes": 2006,
  "created_at": "<timestamp>",
  "path": null,
  "sanitized_name": null,
  "user_uuid": null
}
```

`uuid` and `file_uuid` were equal in the observed response.

### The OAuth route (the only route Fyrd uses)

`POST https://api.anthropic.com/api/oauth/file_upload`, the cookie-free route the `claude` CLI uses.

Verified live by the owner (2026-12-03, real endpoint, with Fyrd's Claude Code OAuth token):

- `curl -X POST https://api.anthropic.com/api/oauth/file_upload -H "Authorization: Bearer $TOKEN" -F "file=@probe.txt;type=application/octet-stream;filename=probe.txt"` returned `201 Created` with `{"success":true,"path":null,"sanitized_name":null,"file_kind":"blob","file_uuid":"050f77bb-...","file_name":"probe.txt","created_at":"...","user_uuid":"...","size_bytes":38,"media_type":"application/octet-stream","uuid":"050f77bb-..."}`.
- The same request with `type=text/plain` and no explicit filename returned `400 invalid_request_error: Send the file as multipart/form-data, in a part named "file".` Which of the two (the part type or the missing filename) is rejected was not isolated, so Fyrd sends a filename and the CLI's content-type rule.
- The claude.ai route above returns 403 with the same bearer token.

Read from the installed claude binary (v2.1.335) without running it; not verified live beyond the above:

- Headers: `User-Agent: claude-code/2.1.335`, `anthropic-client-version: 2.1.335`, `Authorization: Bearer <OAuth access token>`, and the multipart `Content-Type`. No `anthropic-version`, beta or organization header. Fyrd sends its own `User-Agent: fyrd/<version>` and `anthropic-client-version: <fyrd version>` and does not present itself as the CLI.
- One multipart part `name="file"; filename="<name>"` (CR/LF stripped, `\` and `"` escaped). Its `Content-Type` is the extension's MIME type only when it is `image/png|jpeg|gif|webp` or `video/mp4|quicktime|webm|x-m4v|x-matroska`; otherwise `application/octet-stream`.
- Optional `x-claude-code-upload-lane` header and `session_received` / `download_copy` query parameters (Fyrd sends none).
- The 201 body is parsed for `file_uuid`; a 413 body has `error.details.max_bytes`. The CLI's own size limit is a numeric constant that was not read. Fyrd keeps its own 25 MB cap and claims no documented limit.
- A session worker downloads uploaded files from `GET {api}/api/oauth/files/<file_uuid>/content` with its own bearer token.

Not verified: that a session reads a file uploaded through this route when a `file_attachments` event lists its `file_uuid`. The owner will check that end to end through Fyrd.

## 2. Reference the file in a message

`POST /v1/code/sessions/<cse_id>/events`

The user event carries `file_attachments` next to `message`:

```json
{
  "events": [
    {
      "payload": {
        "type": "user",
        "uuid": "<new uuid>",
        "session_id": "<session id>",
        "parent_tool_use_id": null,
        "message": { "role": "user", "content": "<prompt text>" },
        "file_attachments": [
          {
            "file_uuid": "<from the upload response>",
            "file_name": "README.md",
            "mime_type": "text/markdown",
            "is_image": false
          }
        ]
      }
    }
  ]
}
```

On the first message of a new session, the UI puts a `control_request` event before the user event (`request.subtype` plus `request.mode`, i.e. the permission mode). This matches the `set_permission_mode` finding in `docs/superpowers/spikes/2026-10-29-cloud-sessions.md`.

## 3. Where the file lands

Claude in the session read the first upload at:

```
/root/.claude/uploads/6ca4e69f-54fd-5253-b778-8806cc9b674f/99ca0199-README.md
```

A second upload (`controller.md`, `file_uuid` `21beca2f-c440-4659-990f-a1eb46f3472b`) sent to the same session later landed at:

```
/root/.claude/uploads/6ca4e69f-54fd-5253-b778-8806cc9b674f/21beca2f-controller.md
```

So the pattern is `/root/.claude/uploads/<per-session folder uuid>/<first 8 hex of file_uuid>-<file name>`:

- The folder uuid stayed the same for both uploads, so it is per session (it does not match the session id).
- The prefix is the first 8 characters of the upload's `file_uuid`, so the path is predictable once the folder is known.
- The first upload was still present when the second arrived. Uploads accumulate in the session's folder.

The second message was sent after the session had been idle for about 10 minutes. The UI showed "Connecting" and the reply took about 5 minutes. It finished while the page still showed "running"; a page reload displayed the reply.

## How Fyrd uses this

Files the owner attaches in the console go this way (and only this way). Anthropic's documentation says files uploaded to the Files API (`POST /v1/files`) cannot be downloaded, so a session could never fetch them and Fyrd does not use it.

- **Upload.** When the owner picks a file, `POST /api/hub/uploads` uploads it through `ClaudeOAuthUploads` (the OAuth route above), the only upload route; there is no setting that selects another. The `file_uuid` in the response is held in memory for up to an hour (Fyrd's own bound; the retention is unverified) until the message or answer is sent. At most 1 MiB of a response body is read; a longer one is treated as malformed.
- **Send.** A message with files goes to `POST /v1/code/sessions/cse_<id>/events` as the user event above (`ICloudSessions.SendWithFilesAsync`), with `file_attachments` filled from the uploads. A message without files keeps the CLI send (`claude -p --cloud`).
- **Answers.** A question's answer is a `control_response`, which cannot carry files. An answer with files first posts a user event with the files, then the answer, whose text names the files. A partial answer (one that does not complete a multi-question request) posts its files event immediately, not at the final answer. This is the current behaviour and the owner's choice (2026-12-02).
- **Refusals are errors.** A refused upload or event is a 502 with the reason, shown to the owner. The file is never dropped and there is no fallback (neither to another upload route, nor to telling the session to download it). The files are handed back so the owner can retry.
- **Auth.** `Authorization: Bearer <the Claude Code OAuth token>` from `~/.claude/.credentials.json`; an expired (including exactly at its expiry time) or missing token fails before any request (re-run `claude auth login`). The upload sends no cookie, and Fyrd reads no browser cookies. The removed `FYRD_UPLOAD_ROUTE` and `FYRD_CLAUDE_WEB_*` settings have no effect if still set. The event post uses the OAuth token too, like Fyrd's other `/v1/code` calls.

Not verified live. The 2026-12-03 live results are the ones listed under "The OAuth route" (a hand-made curl upload returned 201; the claude.ai route returned 403 with the bearer token and worked with a cookie). Fyrd's own upload request (its `User-Agent`, `anthropic-client-version` and hand-written `Content-Disposition`) has not reached the real endpoint, and nothing else below has run against a real session:

- A session reads a file uploaded through the OAuth route when a `file_attachments` event lists its `file_uuid`.
- The route and the `file_attachments` shape stay as captured; they are undocumented.
- A user event posted over HTTP is read by the session as a peer's message ("Another Claude session sent a message", see `docs/superpowers/spikes/2026-11-02-owner-turn-probe.md`), not as the owner's turn, because only the CLI stamps its client platform. Messages with files therefore reach the session wrapped as a peer's. This conflicts with the recorded rule "no relaying text as user events"; the owner allowed it as an exception on 2026-12-02 for attachment events only (a `file_attachments` user event, and the files event before an answer), and the live behaviour is still unverified (see the Decision section of that note).
- A session waiting on a question accepts the files event that arrives before its answer.
- The `file_attachments` event post is accepted with the OAuth token. Fyrd's other `/v1/code` calls use it, but the capture was made with cookies.

## Other things the capture showed

- **Session paths.** The web UI creates sessions with `POST /v1/code/sessions`, not `/v1/sessions`. The body is `{title, tags, environment_id, events, config: {append_system_prompt, model, effort_level, sources, outcomes}}`. Fyrd's design doc lists `session_context` where the UI sends `config`. Fyrd's client may be using an older alias.
- **Two id forms.** Events are posted to `/v1/code/sessions/cse_<id>/events` and streamed from `.../events/stream`. Status reads and title updates use `/v1/code/sessions/session_<id>`. The suffix after the prefix is the same.
- **Cold start.** The first container took about 3 minutes to set up before Claude replied.

## Clearing a session's context (`/clear`)

Tested on the same probe session, 2026-10-31.

- The web UI sends `/clear` as an ordinary user event, the same shape as any message:
  `{"events":[{"payload":{"type":"user","uuid":"…","session_id":"…","parent_tool_use_id":null,"message":{"role":"user","content":"/clear"}}}]}` to `POST /v1/code/sessions/cse_<id>/events`.
- The session id and URL stay the same. The transcript empties, and context usage dropped from 9% to the 6% baseline.
- Asked afterwards, from memory only, what had been asked earlier and which files were attached, Claude replied `NONE`.
- Uploaded files stay on disk under `/root/.claude/uploads/`; `/clear` clears the conversation, not the filesystem.

Not yet verified:

- Whether `append_system_prompt` set at creation survives `/clear`. The probe session was created from the UI, which sends no persona.
- Whether `/clear` runs when it arrives through the `claude-code-remote` connector's `send_message` (a turn "sent by a session") instead of from a client posting the user event directly. The cross-session messaging docs say such messages never run commands.

## The `claude-code-remote` tools

The probe session's MCP server list showed `claude-code-remote` among the claude.ai connectors. It reaches cloud sessions as a connector, not from the laptop's MCP config.

## Open questions

- The live check on a real session is outstanding: a session reading a file uploaded through OAuth when a `file_attachments` event lists it, and Fyrd's own upload request, have not run against the real services. Also open: whether a session needs the CLI's optional `x-claude-code-upload-lane` header or `session_received` / `download_copy` query parameters (Fyrd sends none); only a live run can settle it. The owner's exception for attachment events (2026-12-02) does not settle how the session behaves.
- Whether a running session, or one blocked on a question, accepts the files event or drops it.
- Size and type limits on uploads (the OAuth route reports `max_bytes` on a 413).
- How long an uploaded file stays retrievable. Files did survive a ~10 minute idle pause (the folder was still there on resume); a full VM reclaim is untested.
