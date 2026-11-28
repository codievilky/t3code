import {
  ForwardCompatibleArray,
  ServerProviderUsageLimits,
  TrimmedNonEmptyString,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import {
  providerProbeEnvironment,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type {
  AntigravityExecutable,
  AntigravityInstallationError,
} from "./AntigravityInstallation.ts";
import { antigravityEnvironment } from "./antigravityAuthSupport.ts";
import { antigravitySupportsFileQuota } from "./acp/AntigravityAcpSupport.ts";

const refreshIntervalMs = 15 * 60_000;
const failureIntervalMs = 30 * 60_000;
const Bucket = Schema.Struct({
  id: TrimmedNonEmptyString,
  window: TrimmedNonEmptyString,
  name: Schema.optional(Schema.String),
  remaining_fraction: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});
const decodeUsage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      command: Schema.Struct({
        name: Schema.Literals(["usage", "quota"]),
        data: Schema.Struct({
          groups: ForwardCompatibleArray(
            Schema.Struct({
              name: TrimmedNonEmptyString,
              buckets: ForwardCompatibleArray(Bucket),
            }),
          ),
        }),
      }),
    }),
  ),
);
const Reading = Schema.fromJsonString(
  Schema.Struct({
    credential: Schema.String,
    nextReadAt: Schema.Number,
    limits: Schema.optional(ServerProviderUsageLimits),
  }),
);
const encodeReading = Schema.encodeSync(Reading);
const decodeReading = Schema.decodeUnknownOption(Reading);

function readWindows(stdout: string) {
  const usage = decodeUsage(stdout);
  const windows = new Map<string, ServerProviderUsageWindow>();
  if (Option.isNone(usage)) return windows;
  for (const group of usage.value.command.data.groups) {
    for (const bucket of group.buckets) {
      if (bucket.disabled) continue;
      const reset = DateTime.make(bucket.reset_time ?? "");
      const period = bucket.window;
      windows.set(bucket.id, {
        id: bucket.id,
        label: `${group.name} · ${bucket.name?.trim() || period}`,
        kind:
          period === "5h"
            ? "session"
            : period === "weekly" || period === "monthly"
              ? period
              : "other",
        usedPercent: (1 - bucket.remaining_fraction) * 100,
        ...(Option.isSome(reset) && DateTime.toEpochMillis(reset.value) > 0
          ? { resetsAt: DateTime.formatIso(reset.value) }
          : {}),
        ...(period === "5h"
          ? { windowDurationMins: 300 }
          : period === "weekly"
            ? { windowDurationMins: 10_080 }
            : {}),
      });
    }
  }
  return windows;
}

export const makeAntigravityUsageLimits = Effect.fn("AntigravityUsageLimits.make")(
  function* (input: {
    readonly profileDirectory: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly acquire: Effect.Effect<
      AntigravityExecutable,
      AntigravityInstallationError,
      Scope.Scope
    >;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const permit = yield* Semaphore.make(1);
    const tokenPath = path.join(
      input.profileDirectory,
      "antigravity-acp",
      "antigravity-oauth-token",
    );
    const cachePath = path.join(input.profileDirectory, "t3-usage-limits.json");
    // Track identity by file metadata. OAuth belongs to the CLI; T3 never reads the token.
    const credentialStamp = fs.stat(tokenPath).pipe(
      Effect.map((info) =>
        info.type === "File"
          ? `${info.ino.valueOrUndefined}:${info.size}:${info.mtime.valueOrUndefined?.getTime()}`
          : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
    );
    const load = fs.readFileString(cachePath).pipe(
      Effect.map((value) => Option.getOrUndefined(decodeReading(value))),
      Effect.orElseSucceed(() => undefined),
    );
    const save = (reading: typeof Reading.Type) =>
      writeFileStringAtomically({ filePath: cachePath, contents: encodeReading(reading) });

    return Effect.fn("AntigravityUsageLimits.read")(
      function* (observedVersion: string | null) {
        const now = yield* DateTime.now;
        const checkedAt = DateTime.formatIso(now);
        const failed = makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Could not read Antigravity limits from the CLI.",
        });
        const credential = yield* credentialStamp;
        if (credential === undefined) {
          return makeUnavailableUsageLimits({
            checkedAt,
            reason: "unsupported",
            message: "Sign in with Google to see Antigravity limits.",
          });
        }
        const previous = yield* load;
        const cached = previous?.credential === credential ? previous.limits : undefined;
        const timestamp = DateTime.toEpochMillis(now);
        if (previous && timestamp < previous.nextReadAt) return cached ?? failed;

        return yield* Effect.gen(function* () {
          const executable = yield* input.acquire;
          if (!antigravitySupportsFileQuota(executable.version ?? observedVersion)) {
            return makeUnavailableUsageLimits({
              checkedAt,
              reason: "unsupported",
              message: "Antigravity limits require CLI 1.5.16 or newer.",
            });
          }
          // Reserve the longest cooldown first so interruption or a restart cannot restart the request.
          yield* save({
            credential,
            nextReadAt: timestamp + failureIntervalMs,
            ...(cached ? { limits: cached } : {}),
          });
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-limits-" });
          const {
            DISPLAY: _display,
            WAYLAND_DISPLAY: _wayland,
            ...environment
          } = input.environment;
          const env = antigravityEnvironment(
            {
              platform,
              geminiHome: input.profileDirectory,
              tempDirectory: cwd,
              browserCommand: "",
            },
            providerProbeEnvironment(environment),
            { authMethod: "oauth-personal", apiKey: "", gcpProject: "", gcpLocation: "" },
          );
          const command = ChildProcess.make(
            executable.executablePath,
            [
              "--gemini_dir",
              input.profileDirectory,
              "--app_data_dir",
              "antigravity-acp",
              "--print",
              "/usage",
              "--output-format",
              "json",
              "--print-timeout",
              "15s",
            ],
            { cwd, env, extendEnv: false, stdin: "ignore" },
          );
          const result = yield* spawnAndCollect(executable.executablePath, command, {
            maxStdoutBytes: 256 * 1024,
          }).pipe(Effect.timeoutOption("20 seconds"));
          const windows =
            Option.isSome(result) && result.value.code === 0
              ? readWindows(result.value.stdout)
              : undefined;
          const currentCredential = yield* credentialStamp;
          if (currentCredential === undefined) return failed;
          if (!windows?.size) return currentCredential === credential ? (cached ?? failed) : failed;
          // The driver's auth scope stops this read before another T3 sign-in can write the profile.
          // The CLI can still renew the current token during a successful read.
          const limits = makeUsageLimits({ checkedAt, windows: windows.values() });
          yield* save({
            credential: currentCredential,
            nextReadAt: timestamp + refreshIntervalMs,
            limits,
          });
          return limits;
        }).pipe(
          Effect.scoped,
          Effect.catch(() =>
            credentialStamp.pipe(
              Effect.map((current) => (current === credential ? (cached ?? failed) : failed)),
            ),
          ),
        );
      },
      permit.withPermits(1),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  },
);
