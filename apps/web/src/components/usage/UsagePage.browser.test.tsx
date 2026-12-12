import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { UsagePage } from "./UsagePage";

const state = vi.hoisted(() => ({
  refresh: vi.fn(),
  setConnected: (_registry: AtomRegistry.AtomRegistry, _ids: readonly EnvironmentId[]) => {},
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser unit test isolates presentation state without a live host connection
vi.mock(import("../../state/presentation"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const ready = { connection: { phase: "connected" }, serverConfig: {} } as const;
  const atom = Atom.make(new Map<EnvironmentId, typeof ready>());
  state.setConnected = (registry, ids) => registry.set(atom, new Map(ids.map((id) => [id, ready])));
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: atom as never,
    },
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser unit test isolates usage query state without a live host connection
vi.mock(import("../../state/usage"), async () => {
  const { USAGE_CONTRACT_VERSION } = await import("@t3tools/contracts");
  const { mergeUsage } = await import("@t3tools/shared/usageMerge");
  const merged = mergeUsage([], USAGE_CONTRACT_VERSION);
  return {
    useUsage: () => ({
      merged,
      environments: [],
      selectedEnvironments: [],
      shown: null,
      isPartial: false,
      refresh: vi.fn(),
    }),
  } as never;
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser unit test captures refresh command calls without a live host connection
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.refresh) as never,
}));

it("requests on-demand limits on entry and refresh without polling again when another environment connects", async () => {
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success({ providers: [] }));
  const registry = AtomRegistry.make();
  const first = EnvironmentId.make("usage-entry-first");
  const second = EnvironmentId.make("usage-entry-second");
  state.setConnected(registry, [first]);

  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <UsagePage />
    </RegistryContext.Provider>,
  );
  const automaticInput = { limitsOnly: true, fresh: false, includeOnDemandLimits: true };
  const manualInput = { limitsOnly: true, fresh: true, includeOnDemandLimits: true };
  expect(state.refresh.mock.calls).toEqual([[{ environmentId: first, input: automaticInput }]]);

  await act(() => state.setConnected(registry, [first, second]));
  expect(state.refresh).toHaveBeenCalledTimes(1);

  await page.getByRole("button", { name: "Refresh limits" }).click();
  expect(state.refresh.mock.calls).toEqual([
    [{ environmentId: first, input: automaticInput }],
    [{ environmentId: first, input: manualInput }],
    [{ environmentId: second, input: manualInput }],
  ]);
});
