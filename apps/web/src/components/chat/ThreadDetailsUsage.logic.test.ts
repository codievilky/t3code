import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("keeps an instance's failed reading instead of a hub it is not sent to", () => {
    const failed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const direct = { ...claudeInstance(failed), auth: { status: "authenticated" as const } };
    const elsewhere = claudeInstance(unsupported);
    const readableHub = hub("Hub", [{ id: "a.json", limits: limitsAt(20) }]);
    const otherHub = hub("Other", [{ id: "a.json", limits: limitsAt(20) }], "http://hub");
    expect(resolveThreadDetailsLimits(instanceId, null, [direct], [readableHub], now)).toEqual({
      kind: "instance",
      limits: failed,
    });
    expect(resolveThreadDetailsLimits(instanceId, null, [elsewhere], [otherHub], now)).toEqual({
      kind: "instance",
      limits: unsupported,
    });
  });

  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });

  it("uses the selected Antigravity family, including its default alias and separate Gemini pools", () => {
    const windows = [
      { id: "gemini-5h", kind: "session", label: "Gemini · 5h", usedPercent: 20 },
      { id: "gemini-weekly", kind: "weekly", label: "Gemini · Weekly", usedPercent: 30 },
      { id: "3p-weekly", kind: "weekly", label: "Claude and GPT · Weekly", usedPercent: 80 },
      {
        id: "gemini-argon-weekly",
        kind: "weekly",
        label: "Gemini Argon · Weekly",
        usedPercent: 40,
      },
    ] as const;
    const provider: ServerProvider = {
      ...claudeInstance({ checkedAt, windows }),
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-hydrogen",
          aliases: ["antigravity-default"],
          name: "Gemini",
          isCustom: false,
          capabilities: null,
        },
      ],
    };
    for (const [model, ids] of [
      ["antigravity-default", ["gemini-5h", "gemini-weekly"]],
      ["ag/gemini-4-argon", ["gemini-argon-weekly"]],
      ["claude-opus-4-6-thinking", ["3p-weekly"]],
      ["gpt-oss-120b", ["3p-weekly"]],
      ["gemini-4-carbon", []],
    ] as const) {
      const resolved = resolveThreadDetailsLimits(instanceId, model, [provider], [], now);
      expect(
        resolved?.kind === "instance" ? resolved.limits.windows.map((window) => window.id) : [],
      ).toEqual(ids);
    }
  });

  it("keeps shared Claude limits and excludes another model's weekly limit in native and hub views", () => {
    const shared = limitsAt(25).windows[0]!;
    const windows = [
      shared,
      { ...shared, id: "seven_day", kind: "weekly", label: "Weekly" },
      { ...shared, id: "seven_day_sonnet", kind: "weekly", label: "Weekly · Sonnet" },
      { ...shared, id: "seven_day_opus", kind: "weekly", label: "Weekly · Opus" },
    ] as const;
    const limits = { checkedAt, windows };
    const model = "claude-sonnet-4-6[1m]";
    const own = resolveThreadDetailsLimits(instanceId, model, [claudeInstance(limits)], [], now);
    const pooled = resolveThreadDetailsLimits(
      instanceId,
      model,
      [claudeInstance(unsupported)],
      [hub("Hub", [{ id: "a.json", limits }])],
      now,
    );
    expect(own?.kind === "instance" && own.limits.windows.map(({ id }) => id)).toEqual([
      "five_hour",
      "seven_day",
      "seven_day_sonnet",
    ]);
    expect(pooled?.kind === "pool" && pooled.windows.map(({ id }) => id)).toEqual([
      "five_hour",
      "seven_day",
      "seven_day_sonnet",
    ]);
  });
});

describe("resolveThreadHttpQuotas", () => {
  it("shows only the quota accounts bound to the thread's provider instance", () => {
    const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 } as const;
    const source: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("quota"),
      kind: "http",
      label: "Quota server",
      checkedAt,
      accounts: [],
      quotaAccounts: [
        { id: "bound", label: "Work plan", providerInstanceId: instanceId, windows: [window] },
        { id: "unbound", label: "Unbound", windows: [window] },
        {
          id: "other",
          label: "Other plan",
          providerInstanceId: ProviderInstanceId.make("other"),
          windows: [window],
        },
      ],
    };
    expect(
      resolveThreadHttpQuotas(instanceId, [source]).map((quota) => quota.accountLabel),
    ).toEqual(["Work plan"]);
    expect(resolveThreadHttpQuotas(null, [source])).toEqual([]);
  });
});
