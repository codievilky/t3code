import {
  AuthProvidersManageScope,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { fakeTimers, render } from "../../../test/render";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser unit test isolates environment scope without a live host connection
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (id, scope) => id === "thread-details" && scope === AuthProvidersManageScope,
}));

it("shows the selected model's compact limits and an entry point when usage needs authorization", async () => {
  const instanceId = ProviderInstanceId.make("antigravity");
  const checkedAt = "2026-11-28T04:00:00.000Z";
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.5.18",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Gemini Models · Five Hour Limit Remaining",
          usedPercent: 25,
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Gemini Models · Weekly Limit Remaining",
          usedPercent: 80,
        },
        {
          id: "3p-5h",
          kind: "session",
          label: "Claude and GPT models · Five Hour Limit Remaining",
          usedPercent: 40,
        },
        {
          id: "3p-weekly",
          kind: "weekly",
          label: "Claude and GPT models · Weekly Limit Remaining",
          usedPercent: 50,
        },
      ],
    },
  };
  const sidebar = (model: string, currentProvider = provider) => (
    <div className="w-60">
      <ThreadDetailsUsage
        environmentId={EnvironmentId.make("thread-details")}
        providerInstanceId={instanceId}
        model={model}
        providers={[currentProvider]}
        sources={[]}
      />
    </div>
  );
  localStorage.removeItem(
    `t3code:thread-details:collapsed-limits:${JSON.stringify(["thread-details", "antigravity"])}`,
  );
  await using screen = await render(sidebar("gemini-4-hydrogen"));
  await screen.getByRole("button", { name: /Antigravity/ }).click();
  await expect.element(screen.getByText("5h", { exact: true })).toBeVisible();
  await expect
    .element(
      screen
        .getByRole("link", { name: "Gemini Models · Weekly Limit Remaining: 20% left" })
        .getByText("Week", { exact: true }),
    )
    .toBeVisible();
  await expect
    .element(
      screen.getByRole("link", { name: "Gemini Models · Five Hour Limit Remaining: 75% left" }),
    )
    .toHaveAttribute("href", "/usage");
  await expect
    .element(screen.getByRole("link", { name: /Claude and GPT models/ }))
    .not.toBeInTheDocument();

  await screen.rerender(sidebar("claude-opus-4-6-thinking"));
  await expect.element(screen.getByText("5h", { exact: true })).toBeVisible();
  await expect
    .element(
      screen
        .getByRole("link", { name: "Claude and GPT models · Weekly Limit Remaining: 50% left" })
        .getByText("Week", { exact: true }),
    )
    .toBeVisible();
  await expect
    .element(
      screen.getByRole("link", {
        name: "Claude and GPT models · Five Hour Limit Remaining: 60% left",
      }),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Gemini Models/ })).not.toBeInTheDocument();

  await screen.rerender(
    sidebar("claude-opus-4-6-thinking", {
      ...provider,
      usageLimits: { checkedAt, windows: [], needsUsageAccess: true },
    }),
  );
  await expect.element(screen.getByText("5h", { exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Set up" }).click();
  await expect.element(page.getByRole("dialog", { name: "Show agent usage?" })).toBeVisible();
});

it("shows how long until each Antigravity quota resets", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-28T04:00:00.000Z"));
  const instanceId = ProviderInstanceId.make("antigravity");
  const checkedAt = "2026-11-28T04:00:00.000Z";
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.5.18",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Gemini Models · Five Hour Limit Remaining",
          usedPercent: 25,
          resetsAt: "2026-11-28T07:30:00.000Z",
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Gemini Models · Weekly Limit Remaining",
          usedPercent: 80,
        },
      ],
    },
  };
  localStorage.setItem(
    `t3code:thread-details:collapsed-limits:${JSON.stringify(["thread-details", "antigravity"])}`,
    JSON.stringify({ [JSON.stringify(["antigravity", null])]: false }),
  );
  await using screen = await render(
    <div className="w-60">
      <ThreadDetailsUsage
        environmentId={EnvironmentId.make("thread-details")}
        providerInstanceId={instanceId}
        model="gemini-4-hydrogen"
        providers={[provider]}
        sources={[]}
      />
    </div>,
  );
  // Assert synchronously: expect.element polls on timers this test fakes.
  const visibleText = (element: Element) =>
    element instanceof HTMLElement ? element.innerText.replace(/\n+/g, " ") : "";
  const fiveHour = screen.getByRole("link", { name: /Five Hour Limit Remaining/ }).element();
  expect(fiveHour.getAttribute("aria-label")).toMatch(
    /^Gemini Models · Five Hour Limit Remaining: 75% left\. .*Resets in 3h 30m/,
  );
  expect(visibleText(fiveHour)).toBe("5h 75% 3h 30m");
  const weekly = screen.getByRole("link", { name: /Weekly Limit Remaining/ }).element();
  expect(visibleText(weekly)).toBe("Week 20%");
});
