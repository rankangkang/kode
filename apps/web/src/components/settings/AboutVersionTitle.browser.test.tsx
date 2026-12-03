import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { APP_VERSION, T3_UPSTREAM_VERSION } from "../../branding";
import { AnchoredToastProvider } from "../ui/toast";
import { AboutUpstreamVersionTitle, AboutVersionTitle } from "./AboutVersionTitle";

it("copies the version without a notification", async () => {
  await using screen = await render(
    <AnchoredToastProvider>
      <AboutVersionTitle />
    </AnchoredToastProvider>,
  );
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

  await screen.getByRole("button", { name: `Copy version ${APP_VERSION}` }).click();

  expect(write).toHaveBeenCalledWith(APP_VERSION);
  await expect.element(page.getByText(/^Copied!?$/)).not.toBeInTheDocument();
});

it("displays and copies the upstream T3 Code version", async () => {
  await using screen = await render(
    <AnchoredToastProvider>
      <AboutUpstreamVersionTitle />
    </AnchoredToastProvider>,
  );
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

  await expect.element(screen.getByText("T3 Code")).toBeVisible();
  await screen.getByRole("button", { name: `Copy version ${T3_UPSTREAM_VERSION}` }).click();

  expect(write).toHaveBeenCalledWith(T3_UPSTREAM_VERSION);
});
