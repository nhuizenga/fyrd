# Autolinks: PR numbers, branches and commits in message text

Only one viable approach (a remark plugin plus a React context carrying the session's repos), so no competing proposals.

## Finding
The console renders message text through `console/src/components/Markdown.tsx` (react-markdown + remark-gfm). GFM autolinks only bare URLs.
Nothing converts `#123`, branch names or commit hashes today, and the text has no repository context: `Markdown` receives only the string.
So the bug is not one failing regex: no form of `#123` is linked, and branches and hashes are not either.

## Approach
1. `console/src/autolink.ts` (pure, unit-tested): `remarkAutolink(refs)` is a remark plugin that visits mdast `text` nodes and replaces matches with `link` nodes.
   Text under a `link`, `linkReference`, `definition`, `code` or `image` is never visited, so links never nest. The result renders through React (no `dangerouslySetInnerHTML`).
2. Repository context: `RepoLinkContext` (React context) holds `{ repos, branches, pullRequests, prBranches }`, built by `refsForSession` from a session's `repos`/`repo`, `branches`/`branch`, `pullRequests` and the head and base branch of each PR the console has a status for (the per-session PR read, else the hub state's listed PRs). The PR URLs also contribute their owner/repo. `SessionsScreen` provides it for the selected session and `InboxScreen` for each conversation it shows (question and notification cards, from the card's session). `Markdown` reads it; with no context (a session the hub does not list) only explicit `owner/repo#N` is linked.
   Which repo a bare reference belongs to (`repoFor`): the session's candidate repos are its `repos` in the server's order (the first is the **primary**), then repos named only by a PR URL (newest PR first). With one candidate, every reference goes to it. With several:
   - `#N` goes to the repo whose session PR has number N. If PRs in several repos have N, the earlier candidate (primary first) wins. No PR has N: the primary repo.
   - A branch goes to the repo whose PR has it as head or base (`prBranches`); several or none: the primary repo.
   - A commit hash has no per-repo evidence in the console's data, so it goes to the primary repo.
   - With no session repos at all, the primary is the newest PR's repo; with no repo and no PR URL nothing is linked.
   So a reference is never left unlinked just because the session has several repos; when no evidence points elsewhere it goes to the primary repo, and the link may then 404 if the object lives in another repo. Explicit `owner/repo#N` and full URLs are unaffected.
3. Forms linked (`https://github.com/<owner>/<repo>/...`):
   - `#N` (1-7 digits) to `/pull/N` (GitHub redirects issues): at the start or end of text, after spaces and punctuation or brackets, several per line, `PR #12`, inside markdown emphasis and lists. Not when glued to a word or slash (`foo#1`, `a/#1`, `&#38;`). `owner/repo#N` links to that repo.
   - Commits: 40 hex, or 7-12 hex containing at least one digit and one letter a-f (so `1234567`, `deadbeef`, `decade` and words are left alone), lowercase, bounded by non-word characters, to `/commit/<sha>`.
   - Branches: a name with `/` whose first segment is a known prefix (`fyrd`, `feature`, `fix`, `bugfix`, `hotfix`, `chore`, `release`, `claude`), any name in the session's own branch list, or any PR head or base branch the session's PRs have (the console's source of truth for "exists in the repo": the server exposes no repo-wide branch list). A one-word known branch links in plain text only when it contains `-`, `_`, `.` or a digit; one-word names like `main` link only when the whole inline code span is that name. Preceded by `/`, `.`, `@`, `:` or a word character it is not linked, so file paths and URLs are left alone.
   - An inline code span whose entire content is one such reference becomes a link around the code span.
4. Trust boundary: owner, repo, branch segments and sha are validated against strict patterns (no `..`, empty segments, `.lock`), then each branch segment is `encodeURIComponent`-encoded. Only `https://github.com/` URLs are produced; anything failing validation stays plain text.
5. Tests: `autolink.test.ts` (each case above, the multi-repo rules and the false positives), `Markdown.test.tsx` (anchors, `target=_blank`, no nesting, multi-repo), `InboxScreen.test.tsx` (question and notification conversations), and Playwright checks in `console/e2e/console.spec.ts` for a single-repo session, a multi-repo session and the Inbox, with mocked transcripts.

## Not covered
A branch that exists in the repo but is none of: the session's branches, a PR head or base, or a known-prefix slash name (for example `team/other`, or a one-word name in plain text) stays unlinked. Proving existence for any branch needs a new server endpoint that calls the GitHub REST API (token use, caching, rate limits, which repos a viewer may probe); that design is left to the owner.
6. Bump `version` in `.claude-plugin/plugin.json` once (CLAUDE.md).
