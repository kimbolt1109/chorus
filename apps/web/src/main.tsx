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
