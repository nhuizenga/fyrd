# Autolinks: PR numbers, branches and commits in message text

Only one viable approach (a remark plugin plus a React context carrying the session's repos), so no competing proposals.

## Finding
The console renders message text through `console/src/components/Markdown.tsx` (react-markdown + remark-gfm). GFM autolinks only bare URLs.
Nothing converts `#123`, branch names or commit hashes today, and the text has no repository context: `Markdown` receives only the string.
So the bug is not one failing regex: no form of `#123` is linked, and branches and hashes are not either.

## Approach
1. `console/src/autolink.ts` (pure, unit-tested): `remarkAutolink(refs)` is a remark plugin that visits mdast `text` nodes and replaces matches with `link` nodes.
   Text under a `link`, `linkReference`, `definition`, `code` or `image` is never visited, so links never nest. The result renders through React (no `dangerouslySetInnerHTML`).
2. Repository context: `RepoLinkContext` (React context) holds `{ repos, branches, pullRequests }`. `SessionsScreen` provides it for the selected session from `repos`/`repo`, `branches`/`branch` and `pullRequests` (the PR URLs also contribute their owner/repo). `Markdown` reads it; with no context only explicit `owner/repo#N` is linked.
   The repo for a bare reference: the one repo when the session has exactly one; with several, a `#N` is linked only when one of the session's PR URLs has that number, and branches and hashes are not linked (ambiguous).
3. Forms linked (`https://github.com/<owner>/<repo>/...`):
   - `#N` (1-7 digits) to `/pull/N` (GitHub redirects issues): at the start or end of text, after spaces and punctuation or brackets, several per line, `PR #12`, inside markdown emphasis and lists. Not when glued to a word or slash (`foo#1`, `a/#1`, `&#38;`). `owner/repo#N` links to that repo.
   - Commits: 40 hex, or 7-12 hex containing at least one digit and one letter a-f (so `1234567`, `deadbeef`, `decade` and words are left alone), lowercase, bounded by non-word characters, to `/commit/<sha>`.
   - Branches: a name with `/` whose first segment is a known prefix (`fyrd`, `feature`, `fix`, `bugfix`, `hotfix`, `chore`, `release`, `claude`), or any name in the session's own branch list. A one-word known branch links in plain text only when it contains `-`, `_`, `.` or a digit; one-word names like `main` link only when the whole inline code span is that name. Preceded by `/`, `.`, `@`, `:` or a word character it is not linked, so file paths and URLs are left alone.
   - An inline code span whose entire content is one such reference becomes a link around the code span.
4. Trust boundary: owner, repo, branch segments and sha are validated against strict patterns (no `..`, empty segments, `.lock`), then each branch segment is `encodeURIComponent`-encoded. Only `https://github.com/` URLs are produced; anything failing validation stays plain text.
5. Tests: `autolink.test.ts` (each case above and the false positives), a `Markdown.test.tsx` render test (anchors, `target=_blank`, no nesting), and a Playwright check in `console/e2e/composer.spec.ts`-style spec with a mocked transcript.
6. Bump `version` in `.claude-plugin/plugin.json` once (CLAUDE.md).
