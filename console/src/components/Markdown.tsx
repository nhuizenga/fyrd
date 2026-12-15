import { useContext, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { RepoLinkContext, remarkAutolink } from "../autolink";

/**
 * Renders agent/user message text as GitHub-flavored markdown; links open in a new tab. `#123`, commit hashes and
 * branch names become GitHub links for the repositories in `RepoLinkContext` (see `autolink.ts`).
 */
export default function Markdown({ text }: { text: string }) {
  const refs = useContext(RepoLinkContext);
  const plugins = useMemo(() => [remarkGfm, [remarkAutolink, refs]] as never, [refs]);
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={plugins}
        components={{ a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" /> }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
