import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element #root not found");
}

/** One bundle serves both windows; the quick window is the one labelled "quick". */
async function start(rootEl: HTMLElement): Promise<void> {
  const quick = getCurrentWindow().label === "quick";
  const App = quick
    ? (await import("./quick/QuickWindow")).QuickWindow
    : (await import("./main/MainWindow")).MainWindow;
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start(root);
