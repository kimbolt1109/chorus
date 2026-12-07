import { afterEach, describe, expect, it } from "vitest";

import {
  clearMatchHighlight,
  findMatches,
  highlightMatch,
  matchLabel,
  stepMatch,
} from "./threadFind";

function root(html: string): HTMLElement {
  const element = document.createElement("div");
  element.innerHTML = html;
  document.body.append(element);
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("findMatches", () => {
  it("returns the matching rows in transcript order, ignoring case", () => {
    const tree = root(
      '<div class="user-msg">Hello ledger</div><section class="turn turn--agent"><div class="turn__body">nothing here</div></section><section class="turn turn--agent"><div class="turn__body">LEDGER again</div></section>',
    );
    expect(findMatches(tree, "ledger").map((element) => element.textContent)).toEqual([
      "Hello ledger",
      "LEDGER again",
    ]);
  });

  it("counts a user message once, not as both its body wrapper and its text", () => {
    const tree = root(
      '<section class="turn"><div class="turn__body"><div class="user-msg">export the ledger</div></div></section>' +
        '<section class="turn turn--agent"><div class="turn__body"><div class="prose">The ledger is exported.</div></div></section>',
    );
    expect(findMatches(tree, "ledger").map((element) => element.textContent)).toEqual([
      "export the ledger",
      "The ledger is exported.",
    ]);
  });

  it("does not match an attachment-only user turn through its wrapper body", () => {
    const tree = root(
      '<section class="turn"><div class="turn__body"><div class="user-attachments">ledger.csv</div></div></section>',
    );
    expect(findMatches(tree, "ledger")).toEqual([]);
  });

  it("returns nothing for a blank term or no root", () => {
    const tree = root('<div class="user-msg">Hello</div>');
    expect(findMatches(tree, "   ")).toEqual([]);
    expect(findMatches(null, "hello")).toEqual([]);
  });
});

describe("stepMatch and matchLabel", () => {
  it("wraps forward and backward around the match count", () => {
    expect(stepMatch(0, 3, 1)).toBe(1);
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(0);
  });

  it("labels the current match or says there are none", () => {
    expect(matchLabel(0, 0)).toBe("No matches");
    expect(matchLabel(1, 5)).toBe("2 of 5");
  });
});

describe("highlightMatch", () => {
  it("moves the current marker and scrolls the row into view", () => {
    const tree = root('<div class="user-msg">one</div><div class="user-msg">two</div>');
    const matches = findMatches(tree, "o");
    let scrolled = 0;
    for (const element of matches) {
      element.scrollIntoView = () => {
        scrolled += 1;
      };
    }
    highlightMatch(matches, 0, -1);
    expect(matches[0]?.getAttribute("data-find-current")).toBe("true");
    highlightMatch(matches, 1, 0);
    expect(matches[0]?.hasAttribute("data-find-current")).toBe(false);
    expect(matches[1]?.getAttribute("data-find-current")).toBe("true");
    expect(scrolled).toBe(2);
  });
});

describe("clearMatchHighlight", () => {
  it("removes the current marker from the element and tolerates no element", () => {
    const tree = root('<div class="user-msg" data-find-current="true">one</div>');
    const element = tree.querySelector<HTMLElement>(".user-msg");
    clearMatchHighlight(element);
    expect(element?.hasAttribute("data-find-current")).toBe(false);
    expect(() => clearMatchHighlight(null)).not.toThrow();
    expect(() => clearMatchHighlight(undefined)).not.toThrow();
  });

  it("is returned by highlightMatch so a caller can clear the exact element later", () => {
    const tree = root('<div class="user-msg">one</div>');
    const matches = findMatches(tree, "one");
    const marked = highlightMatch(matches, 0, -1);
    expect(marked).toBe(matches[0]);
    expect(highlightMatch(matches, 5, 0)).toBeNull();
    expect(matches[0]?.hasAttribute("data-find-current")).toBe(false);
  });
});

describe("highlightMatch without scrolling", () => {
  it("marks the match but leaves the scroll position alone when scroll is false", () => {
    const tree = root('<div class="user-msg">one</div>');
    const matches = findMatches(tree, "one");
    let scrolled = 0;
    for (const element of matches) {
      element.scrollIntoView = () => {
        scrolled += 1;
      };
    }
    highlightMatch(matches, 0, -1, false);
    expect(matches[0]?.getAttribute("data-find-current")).toBe("true");
    expect(scrolled).toBe(0);
  });
});
