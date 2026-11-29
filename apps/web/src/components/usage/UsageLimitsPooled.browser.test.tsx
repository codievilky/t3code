import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { expect, it, onTestFinished } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

it("groups Antigravity windows by account and gives Gemini the wider column", async () => {
  const viewport = { width: globalThis.innerWidth, height: globalThis.innerHeight };
  onTestFinished(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(1000, 700);
  const windows = [
    {
      id: "gemini-5h",
      kind: "session",
      label: "Gemini Models · Five Hour Limit Remaining",
      usedPercent: 25,
      resetsAt: "2026-10-25T17:00:00.000Z",
    },
    {
      id: "3p-5h",
      kind: "session",
      label: "Claude and GPT models · Five Hour Limit Remaining",
      usedPercent: 40,
    },
    {
      id: "gemini-weekly",
      kind: "weekly",
      label: "Gemini Models · Weekly Limit Remaining",
      usedPercent: 80,
    },
    {
      id: "3p-weekly",
      kind: "weekly",
      label: "Claude and GPT models · Weekly Limit Remaining",
      usedPercent: 50,
    },
  ] satisfies readonly ServerProviderUsageWindow[];
  const account = (name: string, limits: readonly ServerProviderUsageWindow[]): ServerProvider => ({
    instanceId: ProviderInstanceId.make(name),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: name,
    enabled: true,
    installed: true,
    version: "1.5.22",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt, windows: limits },
  });
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: {
          providers: [account("AnitPro", windows), account("AntiUltra", windows.slice(1))],
        },
      },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
  );
  const pro = screen.getByRole("article", { name: "AnitPro" });
  const ultra = screen.getByRole("article", { name: "AntiUltra" });
  const gemini = pro.getByRole("region", { name: "Gemini Models" });
  const other = pro.getByRole("region", { name: "Claude and GPT models" });
  await expect.element(gemini.getByRole("button", { name: /5h: 75% left/ })).toBeVisible();
  await expect.element(gemini.getByRole("button", { name: /Weekly: 20% left/ })).toBeVisible();
  await expect.element(gemini.getByText("1h 0m", { exact: true })).toBeVisible();
  await expect.element(other.getByRole("button", { name: /5h: 60% left/ })).toBeVisible();
  await expect.element(other.getByRole("button", { name: /Weekly: 50% left/ })).toBeVisible();
  await expect
    .element(
      ultra
        .getByRole("region", { name: "Gemini Models" })
        .getByRole("button", { name: /Weekly: 20% left/ }),
    )
    .toBeVisible();
  await expect
    .element(
      ultra.getByRole("region", { name: "Gemini Models" }).getByRole("button", { name: /5h/ }),
    )
    .not.toBeInTheDocument();
  expect(gemini.element().getBoundingClientRect().width).toBeGreaterThan(
    other.element().getBoundingClientRect().width,
  );
  await page.viewport(390, 700);
  expect(gemini.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    other.element().getBoundingClientRect().top,
  );
  await gemini.getByRole("button", { name: /5h: 75% left/ }).click();
  await expect.element(page.getByText("Resets", { exact: true })).toBeVisible();
});
