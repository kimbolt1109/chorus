import {
  isFavoriteModel,
  recordModelUse,
  toggleFavoriteModel,
  type ModelUse,
  type RecentModel,
} from "@chorus/core";
import { useCallback, useContext } from "react";

import { usePreferences } from "@/features/sync/usePreferences";
import { ToastContext } from "@/ui/overlays/useToast";

export interface ModelUseState {
  favorites: readonly ModelUse[];
  recents: readonly RecentModel[];
  isFavorite(use: ModelUse): boolean;
  toggleFavorite(use: ModelUse): void;
  /** Remembers the pick for Recent. Never throws and never waits: a failed save loses one count. */
  recordUse(use: ModelUse): void;
}

/** The owner's starred and recently used models, kept in preferences so every device shares them. */
export function useModelUse(): ModelUseState {
  const { preferences, updatePreferences } = usePreferences();
  const notify = useContext(ToastContext);
  const favorites = preferences.favoriteModels;
  const recents = preferences.recentModels;

  const toggleFavorite = useCallback(
    (use: ModelUse) => {
      const adding = !isFavoriteModel(favorites, use);
      updatePreferences({ favoriteModels: toggleFavoriteModel(favorites, use) }).catch(
        (failure: unknown) => {
          notify?.({
            kind: "danger",
            title: adding ? "Could not save the favourite" : "Could not remove the favourite",
            message: failure instanceof Error ? failure.message : "Try again.",
          });
        },
      );
    },
    [favorites, notify, updatePreferences],
  );

  const recordUse = useCallback(
    (use: ModelUse) => {
      // Recents are bookkeeping: if the save fails the pick still stands and only one count is lost.
      updatePreferences({
        recentModels: recordModelUse(recents, use, new Date().toISOString()),
      }).catch(() => undefined);
    },
    [recents, updatePreferences],
  );

  const isFavorite = useCallback((use: ModelUse) => isFavoriteModel(favorites, use), [favorites]);

  return { favorites, recents, isFavorite, toggleFavorite, recordUse };
}
