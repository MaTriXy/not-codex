import type { ProviderUpdateCandidate } from "@notcodex/client-runtime/provider-update-all";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { useProviderUpdateDismissals } from "../providerUpdateDismissal";
import { ProviderUpdateChoiceList, providerUpdateChoices } from "./ProviderUpdateChoices";

const machine = (currentVersion: string, latestVersion: string) => ({
  candidates: [
    {
      driver: "codex",
      version: currentVersion,
      versionAdvisory: { currentVersion, latestVersion },
    } as unknown as ProviderUpdateCandidate,
  ],
});

function Harness(props: { latestVersion: string }) {
  const { hiddenKeys } = useProviderUpdateDismissals();
  return (
    <>
      <output>hidden: {[...hiddenKeys].join(" ")}</output>
      <ProviderUpdateChoiceList
        choices={providerUpdateChoices([
          machine("1.0.0", props.latestVersion),
          machine("1.0.5", props.latestVersion),
          machine("1.0.0", props.latestVersion),
        ])}
      />
    </>
  );
}

describe("provider update choices", () => {
  it("lists a provider once with its versions, and Undo takes Later back", async () => {
    localStorage.clear();
    await using screen = await render(<Harness latestVersion="1.1.0" />);
    await expect.element(screen.getByRole("listitem")).toHaveLength(1);
    await expect.element(screen.getByText("1.0.0, 1.0.5 → 1.1.0")).toBeVisible();
    await screen.getByRole("button", { name: "Later: Codex 1.1.0" }).click();
    await expect.element(screen.getByText("Back in one day")).toBeVisible();
    await expect.element(screen.getByText("hidden: codex:1.1.0")).toBeVisible();
    await screen.getByRole("button", { name: "Offer Codex 1.1.0 again" }).click();
    await expect.element(screen.getByRole("button", { name: /^Later/ })).toBeVisible();
  });

  it("offers the next version after a version was skipped", async () => {
    localStorage.clear();
    await using screen = await render(<Harness latestVersion="1.1.0" />);
    await screen.getByRole("button", { name: "Skip this version: Codex 1.1.0" }).click();
    await expect.element(screen.getByText("Version skipped")).toBeVisible();
    await screen.rerender(<Harness latestVersion="1.2.0" />);
    await expect
      .element(screen.getByRole("button", { name: "Skip this version: Codex 1.2.0" }))
      .toBeVisible();
  });
});
