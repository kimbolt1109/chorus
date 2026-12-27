import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Icon } from "@/ui/icons/Icon";
import { highlightCode, normalizeLanguage } from "./shikiHighlighter";
import "./CodeBlock.css";

interface CodeBlockProps {
  code: string;
  language?: string;
  label?: string;
}

const RECOLOR_EVERY_MS = 500;

interface ColoredCode {
  /** Counts the requests, so that a slow answer never replaces a newer one. */
  request: number;
  code: string;
  lang: string;
  html: string | null;
}

/**
 * The newest colors that fit `code`, or null for plain text. Code that is still being written keeps
 * the colors of its beginning; coloring all of it again for every word would block the page.
 */
function useColoredCode(code: string, lang: string | null): ColoredCode | null {
  const [colored, setColored] = useState<ColoredCode | null>(null);
  const latest = useRef({ request: 0, code: "", lang: "", at: 0 });

  useEffect(() => {
    if (lang === null) return;
    const { request, ...before } = latest.current;
    const grows = request > 0 && before.lang === lang && code.startsWith(before.code);
    if (grows && code === before.code) return;

    const color = () => {
      const next = { request: request + 1, code, lang };
      latest.current = { ...next, at: performance.now() };
      void highlightCode(code, lang).then((html) =>
        setColored((shown) =>
          shown !== null && shown.request > next.request ? shown : { ...next, html },
        ),
      );
    };
    const wait = grows ? before.at + RECOLOR_EVERY_MS - performance.now() : 0;
    if (wait <= 0) {
      color();
      return;
    }
    const timer = window.setTimeout(color, wait);
    return () => window.clearTimeout(timer);
  }, [code, lang]);

  const fits = colored !== null && colored.lang === lang && code.startsWith(colored.code);
  return fits ? colored : null;
}

/** Colored code, followed by the plain text that was written since it was colored. */
function ColoredBody({ html, rest }: { html: string; rest: string }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const code = body.current?.querySelector("code");
    if (!code || rest === "") return;
    const tail = document.createTextNode(rest);
    code.append(tail);
    return () => tail.remove();
  }, [html, rest]);
  return <div className="codeblock__body" ref={body} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function CodeBlock({ code, language, label }: CodeBlockProps) {
  const lang = normalizeLanguage(language);
  const colored = useColoredCode(code, lang);
  const [copied, setCopied] = useState(false);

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
      {colored !== null && colored.html !== null ? (
        <ColoredBody html={colored.html} rest={code.slice(colored.code.length)} />
      ) : (
        <pre className="codeblock__pre">
          <code className="mono">{code}</code>
        </pre>
      )}
    </div>
  );
}
