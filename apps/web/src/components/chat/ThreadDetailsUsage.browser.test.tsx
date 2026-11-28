import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

it("shows compact periods and swaps the sidebar bars when the selected model changes", async () => {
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
  const sidebar = (model: string) => (
    <div className="w-60">
      <ThreadDetailsUsage
        providerInstanceId={instanceId}
        model={model}
        providers={[provider]}
        sources={[]}
      />
    </div>
  );
  await using screen = await render(sidebar("gemini-4-hydrogen"));
  await expect.element(screen.getByText("5h", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Week", { exact: true })).toBeVisible();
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
  await expect.element(screen.getByText("Week", { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByRole("link", {
        name: "Claude and GPT models · Five Hour Limit Remaining: 60% left",
      }),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Gemini Models/ })).not.toBeInTheDocument();
});
