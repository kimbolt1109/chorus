import "@fontsource-variable/manrope";
import "@fontsource-variable/geist-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App, createAppClient } from "@/app/App";

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root element");
const client = createAppClient();
import.meta.hot?.dispose(client.close);
createRoot(root).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);

// The service worker only runs in a production build: it would cache Vite's dev modules.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" });
  });
}
