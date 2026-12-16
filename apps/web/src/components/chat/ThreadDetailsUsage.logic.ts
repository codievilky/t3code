import {
  EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  antigravityWindowLimitsModel,
  claudeWindowLimitsModel,
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  sortUsageWindows,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

function limitsForModel(
  limits: ServerProviderUsageLimits,
  driver: ServerProvider["driver"],
  model: string | null,
): ServerProviderUsageLimits {
  if (model === null) return limits;
  const providerId = model.split("/")[0] ?? "";
  const windows = limits.windows.filter((window) => {
    if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
    if (window.providerIds !== undefined && !window.providerIds.includes(providerId)) return false;
    if (driver === "antigravity") return antigravityWindowLimitsModel(window, model);
    if (driver === "claudeAgent") return claudeWindowLimitsModel(window, model);
    return true;
  });
  return windows.length === limits.windows.length ? limits : { ...limits, windows };
}

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const selectedModel =
    model === null
      ? null
      : (provider.models.find((entry) => entry.slug === model || entry.aliases?.includes(model))
          ?.slug ?? model);
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const fallbackOwn = provider.usageLimits;
  const fallbackWindows = fallbackOwn
    ? sortUsageWindows(provider.driver, fallbackOwn.windows)
    : undefined;
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    (fallbackOwn && fallbackWindows !== fallbackOwn.windows
      ? { ...fallbackOwn, windows: fallbackWindows! }
      : fallbackOwn);
  if (!own) return null;
  const limits = limitsForModel(own, provider.driver, selectedModel);
  const instance =
    own.windows.length > 0 && limits.windows.length === 0 && !limits.unavailable
      ? null
      : { kind: "instance" as const, limits };
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return instance;
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, selectedModel, providers, hubs, now) ?? instance;
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  selectedModel: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes).map((account) => ({
      ...account,
      usageLimits: limitsForModel(account.usageLimits, account.driver, selectedModel),
    })),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers
    .filter((provider) =>
      readable.some(
        (account) =>
          account.driver === provider.driver &&
          account.workspaceId === provider.auth.workspaceId &&
          account.email !== undefined &&
          account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
      ),
    )
    .map((provider) =>
      provider.usageLimits
        ? {
            ...provider,
            usageLimits: limitsForModel(provider.usageLimits, provider.driver, selectedModel),
          }
        : provider,
    );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const windows = collectLimitPools(collectLimitAccounts(presentations), now).flatMap(
    displayLimitWindows,
  );
  return windows.length > 0 ? { kind: "pool", windows } : null;
}

export function poolSources(window: Pick<LimitPoolWindow, "members">) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}
