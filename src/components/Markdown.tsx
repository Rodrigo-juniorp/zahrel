import { type ComponentPropsWithoutRef, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

function Pre(props: ComponentPropsWithoutRef<"pre">) {
  const { children, ...rest } = props;
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    const text = ref.current?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  }

  return (
    <pre ref={ref} {...rest}>
      {children}
      <button type="button" className="code-copy" onClick={copy} aria-label="Copiar código">
        {copied ? "copiado" : "copiar"}
      </button>
    </pre>
  );
}

const components: Components = {
  pre: Pre,
  a: (props) => <a {...props} target="_blank" rel="noreferrer noopener" />,
};

export function Markdown({ content }: { content: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
