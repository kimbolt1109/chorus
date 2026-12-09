import { Component, Suspense, type ErrorInfo, type ReactNode } from "react";

import { Button } from "@/ui/controls/Button";
import { EmptyState } from "@/ui/display/EmptyState";

/**
  Wraps a lazy route view. While its chunk loads it shows the skeleton block the views use for
  their first read. If the chunk cannot load (offline on a page not cached yet, or a release
  that replaced the file), it explains that and offers a reload instead of leaving a blank app.
*/
export class RouteBoundary extends Component<
  { label: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Could not show this page", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <EmptyState
          title="This page did not load"
          description="Check your connection, then reload Uriel."
          icon="alert-circle"
        >
          <Button onClick={() => location.reload()}>Reload</Button>
        </EmptyState>
      );
    }
    return (
      <Suspense
        fallback={
          <div
            className="skeleton"
            style={{ height: 220 }}
            aria-busy="true"
            aria-label={this.props.label}
          />
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}
