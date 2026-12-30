import { describe, expect, it } from "vitest";
import { resolveBackendUrl } from "../lib/backend.js";

describe("desktop backend URL resolution", () => {
  it("uses the port selected by the packaged Tauri process", async () => {
    await expect(
      resolveBackendUrl({
        tauri: true,
        development: false,
        configuredUrl: "http://127.0.0.1:18321",
        getPort: async () => 43123,
      })
    ).resolves.toBe("http://127.0.0.1:43123");
  });

  it("fails closed when packaged port discovery is unavailable", async () => {
    await expect(
      resolveBackendUrl({
        tauri: true,
        development: false,
        getPort: async () => null,
      })
    ).rejects.toThrow("Desktop backend port discovery failed");
  });

  it("preserves configured browser and Tauri-dev routing", async () => {
    await expect(
      resolveBackendUrl({
        tauri: false,
        development: false,
        configuredUrl: "/backend",
      })
    ).resolves.toBe("/backend");
    await expect(
      resolveBackendUrl({
        tauri: true,
        development: true,
        configuredUrl: "",
      })
    ).resolves.toBe("");
  });
});
