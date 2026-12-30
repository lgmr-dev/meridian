import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import ApiKeyModal from "../components/ui/ApiKeyModal";
import { T } from "../i18n";

describe("API key modal for a developer plug-in entry", () => {
  it("shows the developer source and no write controls", () => {
    render(<ApiKeyModal configured source="developer" onClose={() => {}} />);

    expect(screen.getByText(T.apiKeyModal.developerHint)).toBeVisible();
    expect(screen.getByText(T.apiKeyModal.configuredViaDeveloper, { exact: false })).toBeVisible();
    expect(screen.queryByPlaceholderText(T.apiKeyModal.placeholder)).toBeNull();
    expect(screen.queryByRole("button", { name: T.apiKeyModal.saveKey })).toBeNull();
    expect(screen.queryByRole("button", { name: T.apiKeyModal.removeKey })).toBeNull();
  });

  it("shows the confirm command for an unconfirmed plug-in", () => {
    render(
      <ApiKeyModal configured={false} source={null} pluginState="unconfirmed" onClose={() => {}} />
    );

    expect(screen.getByText(T.apiKeyModal.unconfirmedHint, { exact: false })).toBeVisible();
    expect(
      screen.getByText("meridian-backend plugin confirm meridian-provider-sharadar")
    ).toBeVisible();
  });

  it("keeps the write controls for a saved key", () => {
    render(<ApiKeyModal configured source="file" onClose={() => {}} />);

    expect(screen.getByPlaceholderText(T.apiKeyModal.placeholder)).toBeVisible();
    expect(screen.getByRole("button", { name: T.apiKeyModal.removeKey })).toBeVisible();
  });
});
