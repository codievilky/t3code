import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(screen.getByText("View usage in ChatGPT with your connected account."))
      .toBeVisible();
  });
});

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Personal", 60, "2026-10-25T18:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});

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
    ...managedChatGpt(name, name),
    driver: ProviderDriverKind.make("antigravity"),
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
