import { useEffect, useState } from "react";

import { Icon } from "@/ui/icons/Icon";
import { highlightCode, normalizeLanguage } from "./shikiHighlighter";
import "./CodeBlock.css";

interface CodeBlockProps {
  code: string;
  language?: string;
  label?: string;
}

export function CodeBlock({ code, language, label }: CodeBlockProps) {
  const lang = normalizeLanguage(language);
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setHtml(null);
    if (!lang) return;
    void highlightCode(code, lang).then((rendered) => {
      if (!cancelled) setHtml(rendered);
    });
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function copy() {
    navigator.clipboard
      ?.writeText(code)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  }

  return (
    <div className="codeblock">
      <div className="codeblock__bar">
        <span className="codeblock__lang mono">{label || lang || "text"}</span>
        <button
          type="button"
          className="codeblock__copy"
          aria-label={copied ? "Copied code" : "Copy code"}
          onClick={copy}
        >
          <Icon name={copied ? "check" : "copy"} size="sm" />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      {html !== null ? (
        <div className="codeblock__body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="codeblock__pre">
          <code className="mono">{code}</code>
        </pre>
      )}
    </div>
  );
}
