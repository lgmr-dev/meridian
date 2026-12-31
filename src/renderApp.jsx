import "@fontsource-variable/inter/opsz.css";
import "@fontsource-variable/inter/opsz-italic.css";
import "./persistedKeyRules.js";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import { ConfigSyncProvider } from "./hooks/useConfigSync.jsx";
import { I18nProvider } from "./hooks/useI18n.jsx";
import { ThemeProvider } from "./hooks/useTheme.jsx";

const CHART_LAYER = 'g[class^="recharts-zIndex-layer_"]';

function keepChartLayersOutOfTabOrder(records) {
  for (const { addedNodes } of records) {
    for (const node of addedNodes) {
      if (!(node instanceof globalThis.Element)) continue;
      const layers = node.matches(CHART_LAYER) ? [node] : node.querySelectorAll(CHART_LAYER);
      for (const layer of layers) layer.setAttribute("tabindex", "-1");
    }
  }
}

new globalThis.MutationObserver(keepChartLayersOutOfTabOrder).observe(document.body, {
  childList: true,
  subtree: true,
});

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ConfigSyncProvider>
      <ThemeProvider>
        <I18nProvider>
          <App />
        </I18nProvider>
      </ThemeProvider>
    </ConfigSyncProvider>
  </React.StrictMode>
);
