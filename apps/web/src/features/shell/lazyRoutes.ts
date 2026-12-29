import { lazy } from "react";

/*
  Route views that load on demand. ThreadView and GettingStarted stay eager in
  RouteContent because they are the first screens; everything here is fetched
  the first time its route opens.
*/

export const AutomationView = lazy(() =>
  import("@/features/automation/AutomationView").then(({ AutomationView }) => ({
    default: AutomationView,
  })),
);
export const CouncilList = lazy(() =>
  import("@/features/council/CouncilList").then(({ CouncilList }) => ({ default: CouncilList })),
);
export const CouncilRoom = lazy(() =>
  import("@/features/council/CouncilRoom").then(({ CouncilRoom }) => ({ default: CouncilRoom })),
);
export const LayersView = lazy(() =>
  import("@/features/layers/LayersView").then(({ LayersView }) => ({ default: LayersView })),
);
export const PairView = lazy(() =>
  import("@/features/pair/PairView").then(({ PairView }) => ({ default: PairView })),
);
export const PlaybookView = lazy(() =>
  import("@/features/playbook/PlaybookView").then(({ PlaybookView }) => ({
    default: PlaybookView,
  })),
);
export const SettingsView = lazy(() =>
  import("@/features/settings/SettingsView").then(({ SettingsView }) => ({
    default: SettingsView,
  })),
);
export const TeamView = lazy(() =>
  import("@/features/team/TeamView").then(({ TeamView }) => ({ default: TeamView })),
);
export const TimersPage = lazy(() =>
  import("@/features/timers/TimersPage").then(({ TimersPage }) => ({ default: TimersPage })),
);
export const UsageView = lazy(() =>
  import("@/features/usage/UsageView").then(({ UsageView }) => ({ default: UsageView })),
);
export const WidgetPage = lazy(() =>
  import("@/features/timers/WidgetPage").then(({ WidgetPage }) => ({ default: WidgetPage })),
);
