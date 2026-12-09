import type { FolderEntry, FolderPlace } from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";

import { pickerMode, splitTypedPath, type PickerMode } from "./folderPickerModel";

export const SEARCH_DEBOUNCE_MS = 120;
const COMPLETE_DEBOUNCE_MS = 60;
const COMPLETION_LIMIT = 50;
const SEARCH_LIMIT = 20;

export interface FolderSuggestion {
  key: string;
  name: string;
  path: string;
  /** The folder that holds it; shown dim for a search hit, null where the path is the point. */
  parent: string | null;
  isGitRepo: boolean;
  isProject: boolean;
  group: string | null;
}

export interface FolderSuggestions {
  mode: PickerMode;
  items: FolderSuggestion[];
  /** True while the answer to the current text has not arrived. */
  loading: boolean;
  /** Why there is nothing to show: the server's reason, or null. */
  message: string | null;
  /** A caution about the list, such as a quick look that did not cover everything. */
  note: string | null;
  /** For a typed path, the folder asked about and the start of the name being typed. */
  dir: string;
  prefix: string;
}

interface Answer {
  text: string;
  mode: PickerMode;
  items: FolderSuggestion[];
  message: string | null;
  note: string | null;
  dir: string;
  prefix: string;
}

/**
 * What the combobox lists for the text: places when it is empty, search hits for a word, and the
 * subfolders that complete a typed path. A slow answer to older text never replaces a newer one.
 */
export function useFolderSuggestions(text: string, enabled: boolean): FolderSuggestions {
  const { client } = useRpc();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const trimmed = text.trim();
  const mode = pickerMode(trimmed);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const delay =
      mode === "search" ? SEARCH_DEBOUNCE_MS : mode === "complete" ? COMPLETE_DEBOUNCE_MS : 0;
    const { dir, prefix } = mode === "complete" ? splitTypedPath(trimmed) : { dir: "", prefix: "" };
    const settle = (partial: Partial<Answer>): void => {
      if (cancelled) return;
      setAnswer({
        text: trimmed,
        mode,
        items: [],
        message: null,
        note: null,
        dir,
        prefix,
        ...partial,
      });
    };

    const timer = setTimeout(() => {
      const failed = (error: unknown): void =>
        settle({ message: error instanceof Error ? error.message : "The folder list failed." });
      if (mode === "places") {
        client
          .call("folders.browse", { path: null })
          .then((result) => settle({ items: placeItems(result.places) }), failed);
      } else if (mode === "complete") {
        client.call("folders.browse", { path: dir, prefix, limit: COMPLETION_LIMIT }).then(
          (result) =>
            settle({
              items: result.entries.map((entry) => entryItem(entry, null)),
              note: result.truncated ? "Showing the first 50. Keep typing to narrow it." : null,
            }),
          failed,
        );
      } else {
        client.call("folders.search", { query: trimmed, limit: SEARCH_LIMIT }).then(
          (result) =>
            settle({
              items: result.hits.map((hit) => entryItem(hit, hit.parent)),
              note: result.partial
                ? "A quick look at your usual places. Browse to look anywhere else."
                : null,
            }),
          failed,
        );
      }
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, enabled, mode, trimmed]);

  const current = answer !== null && answer.text === trimmed;
  // Between keystrokes the last list of the same kind stays up; a different kind starts empty.
  const shown = answer !== null && (current || answer.mode === mode) ? answer : null;
  return {
    mode,
    items: shown?.items ?? [],
    loading: !current,
    message: current ? (shown?.message ?? null) : null,
    note: shown?.note ?? null,
    dir: shown?.dir ?? "",
    prefix: shown?.prefix ?? "",
  };
}

function entryItem(entry: FolderEntry, parent: string | null): FolderSuggestion {
  return {
    key: entry.path,
    name: entry.name,
    path: entry.path,
    parent,
    isGitRepo: entry.isGitRepo,
    isProject: entry.isProject,
    group: null,
  };
}

const PROJECT_GROUP = "Where your projects live";
const PLACES_GROUP = "Places";

function placeItems(places: readonly FolderPlace[]): FolderSuggestion[] {
  const ordered = [
    ...places.filter((place) => place.kind === "projects"),
    ...places.filter((place) => place.kind !== "projects"),
  ];
  return ordered.map((place) => ({
    ...entryItem(place, place.path),
    group: place.kind === "projects" ? PROJECT_GROUP : PLACES_GROUP,
  }));
}
