import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { configDefaults } from "vitest/config";
import { availableParallelism } from "node:os";

const BUILD_CHUNK_BUDGET_KB = 1500;
const E2E_COMPOSE = process.env.VITE_E2E_COMPOSE === "1";
const E2E_LOOPBACK_ORIGIN = `http://localhost:${process.env.VITE_PORT || 5173}`;
const VITEST_EXEC_ARGV = process.allowedNodeEnvironmentFlags?.has("--no-experimental-webstorage")
  ? ["--no-experimental-webstorage"]
  : [];
const vendorChunkName = (id) => {
  if (!id.includes("node_modules")) return null;
  if (/node_modules[\\/](recharts|d3-)/.test(id)) return "chart-vendor";
  if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react-vendor";
  return null;
};
const featureChunkName = (id) =>
  /[\\/]src[\\/]features[\\/]stockselection[\\/]/.test(id) ? "stock-selection" : null;

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { entries: ["index.html"] },
  server: {
    port: 5173,
    ...(E2E_COMPOSE ? { allowedHosts: ["meridian"] } : {}),
    watch: {
      ignored: ["**/.claude/worktrees/**"],
      usePolling: process.env.VITE_USE_POLLING === "1",
      interval: 300,
    },
    proxy: {
      "/api": {
        target:
          process.env.VITE_API_PROXY_TARGET || `http://localhost:${process.env.API_PORT || 8000}`,
        changeOrigin: E2E_COMPOSE,
        configure(proxy) {
          if (!E2E_COMPOSE) return;
          proxy.on("proxyReq", (proxyReq, req) => {
            if (req.headers.origin) proxyReq.setHeader("origin", E2E_LOOPBACK_ORIGIN);
          });
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    maxWorkers: Math.max(1, Math.min(2, Math.floor(availableParallelism() / 2))),
    execArgv: VITEST_EXEC_ARGV,
    environmentOptions: {
      jsdom: {
        url: "http://localhost/",
      },
    },
    globals: true,
    globalSetup: ["./src/__tests__/tmpdirGlobalSetup.js"],
    setupFiles: ["./src/__tests__/setup.js"],
    exclude: [...configDefaults.exclude, "**/.claude/worktrees/**", "tests/e2e/**"],
  },
  build: {
    chunkSizeWarningLimit: BUILD_CHUNK_BUDGET_KB,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: vendorChunkName,
            },
            {
              name: featureChunkName,
            },
          ],
        },
      },
    },
  },
});
