import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { isOwnKeyEvent } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";

import {
  clearMatchHighlight,
  findMatches,
  highlightMatch,
  matchLabel,
  stepMatch,
} from "./threadFind";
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
  const matchesRef = useRef<HTMLElement[]>([]);
  const indexRef = useRef(0);
  const highlighted = useRef<HTMLElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);

  /** Adopts a match list and marks `nextIndex` current, scrolling to it only when asked. */
  function adopt(found: HTMLElement[], nextIndex: number, scroll: boolean) {
    clearMatchHighlight(highlighted.current);
    matchesRef.current = found;
    indexRef.current = nextIndex;
    setMatches(found);
    setIndex(nextIndex);
    highlighted.current = highlightMatch(found, nextIndex, -1, scroll);
    previous.current = found.length > 0 ? nextIndex : -1;
  }

  useEffect(() => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => {
      clearMatchHighlight(highlighted.current);
      highlighted.current = null;
      previous.current = -1;
      const target = returnFocus.current;
      if (target !== null && target.isConnected) target.focus();
    };
  }, [scroller]);

  useEffect(() => {
    adopt(findMatches(scroller.current, term), 0, true);
  }, [scroller, term]);

  // A reply streams in while the bar is open, so keep the matches in step with the page.
  useEffect(() => {
    const root = scroller.current;
    if (root === null || term.trim() === "") return;
    let frame = 0;
    const refresh = () => {
      frame = 0;
      const found = findMatches(root, term);
      const current = matchesRef.current;
      if (found.length === current.length && found.every((element, i) => element === current[i])) {
        return;
      }
      const kept = highlighted.current === null ? -1 : found.indexOf(highlighted.current);
      const clamped = Math.min(indexRef.current, Math.max(found.length - 1, 0));
      adopt(found, kept >= 0 ? kept : clamped, false);
    };
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(refresh);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [scroller, term]);

  function step(delta: 1 | -1) {
    const list = matchesRef.current;
    if (list.length === 0) return;
    const next = stepMatch(indexRef.current, list.length, delta);
    clearMatchHighlight(highlighted.current);
    highlighted.current = highlightMatch(list, next, previous.current);
    previous.current = next;
    indexRef.current = next;
    setIndex(next);
  }

  function onContainerKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && isOwnKeyEvent(event)) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  }

  return (
    <div
      className="thread-find"
      role="search"
      aria-label="Find in thread"
      onKeyDown={onContainerKeyDown}
    >
      <Input
        ref={input}
        label="Find in thread"
        icon="search"
        placeholder="Find in this thread"
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        onKeyDown={onInputKeyDown}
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
