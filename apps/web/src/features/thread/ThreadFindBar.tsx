import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";

import { findMatches, highlightMatch, matchLabel, stepMatch } from "./threadFind";
import "./ThreadFind.css";

/**
 * A compact find bar over the transcript: counts matching rows, steps through
 * them with Enter and Shift+Enter, and restores focus on Escape.
 */
export function ThreadFindBar({
  scroller,
  close,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  close(): void;
}) {
  const [term, setTerm] = useState("");
  const [index, setIndex] = useState(0);
  const [matches, setMatches] = useState<HTMLElement[]>([]);
  const previous = useRef(-1);
  const returnFocus = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => {
      previous.current = -1;
      const target = returnFocus.current;
      if (target !== null && target.isConnected) target.focus();
    };
  }, [scroller]);

  useEffect(() => {
    const found = findMatches(scroller.current, term);
    setMatches(found);
    setIndex(0);
    previous.current = -1;
    highlightMatch(found, 0, -1);
    previous.current = found.length > 0 ? 0 : -1;
  }, [scroller, term]);

  function step(delta: 1 | -1) {
    if (matches.length === 0) return;
    const next = stepMatch(index, matches.length, delta);
    highlightMatch(matches, next, previous.current);
    previous.current = next;
    setIndex(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  }

  return (
    <div className="thread-find" role="search" aria-label="Find in thread">
      <Input
        ref={input}
        label="Find in thread"
        icon="search"
        placeholder="Find in this thread"
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        onKeyDown={onKeyDown}
        hint={<span className="thread-find__count num">{matchLabel(index, matches.length)}</span>}
      />
      <Button
        variant="ghost"
        icon="arrow-down"
        aria-label="Next match"
        disabled={matches.length === 0}
        onClick={() => step(1)}
      >
        Next
        <Kbd keys="Enter" />
      </Button>
      <Button
        variant="ghost"
        icon="arrow-up"
        aria-label="Previous match"
        disabled={matches.length === 0}
        onClick={() => step(-1)}
      >
        Previous
        <Kbd keys="Shift+Enter" />
      </Button>
      <IconButton icon="x" label="Close find" onClick={close} />
    </div>
  );
}
