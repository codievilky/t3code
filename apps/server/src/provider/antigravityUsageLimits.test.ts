import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeAntigravityUsageLimits } from "./antigravityUsageLimits.ts";

it.layer(NodeServices.layer)("Antigravity CLI quota", (it) => {
  it.effect(
    "uses the instance file and applies cooldowns across reader recreation and account changes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDirectory = yield* fs.makeTempDirectoryScoped();
        const profile = path.join(profileDirectory, "antigravity-acp");
        const token = path.join(profile, "antigravity-oauth-token");
        yield* fs.makeDirectory(profile);
        let calls = 0;
        let code = 0;
        const renewed = yield* Deferred.make<void>();
        const quotaReady = yield* Deferred.make<void>();
        const response = {
          command: {
            name: "usage",
            data: {
              groups: [
                {
                  name: "Gemini Models",
                  buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.25 }],
                },
                {
                  name: "Claude and GPT",
                  buckets: [
                    {
                      id: "3p-weekly",
                      window: "weekly",
                      remaining_fraction: 0.5,
                      reset_time: "2026-12-01T12:00:00Z",
                    },
                  ],
                },
              ],
            },
          },
        };
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            calls++;
            const first = calls === 1;
            expect(ChildProcess.isStandardCommand(command)).toBe(true);
            if (ChildProcess.isStandardCommand(command)) {
              expect(command.args).toEqual([
                "--gemini_dir",
                profileDirectory,
                "--app_data_dir",
                "antigravity-acp",
                "--print",
                "/usage",
                "--output-format",
                "json",
                "--print-timeout",
                "15s",
              ]);
              expect(command.options.env).toMatchObject({
                AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
                GEMINI_HOME: profileDirectory,
                HTTPS_PROXY: "http://127.0.0.1:8128",
              });
              expect(command.options.env?.GEMINI_API_KEY).toBeUndefined();
            }
            if (first) {
              yield* fs.writeFileString(token, "refreshed token for the first account");
              yield* Deferred.succeed(renewed, undefined);
            }
            const exitCode = ChildProcessSpawner.ExitCode(code);
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(42),
              exitCode: (first ? Deferred.await(quotaReady) : Effect.void).pipe(
                Effect.as(exitCode),
              ),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.succeed(new TextEncoder().encode(JSON.stringify(response))),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
        );
        const makeReader = makeAntigravityUsageLimits({
          profileDirectory,
          environment: { HTTPS_PROXY: "http://127.0.0.1:8128", GEMINI_API_KEY: "ignored" },
          acquire: Effect.succeed({
            executablePath: "/bin/agy",
            version: "1.5.18",
            source: "managed",
            managedVersionDirectory: null,
          }),
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        const read = (yield* makeReader)(null);
        expect((yield* read).unavailable?.reason).toBe("unsupported");
        expect(calls).toBe(0);
        yield* fs.writeFileString(token, "first fixture");
        const firstRead = yield* read.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(renewed);
        yield* TestClock.adjust("10 seconds");
        yield* Deferred.succeed(quotaReady, undefined);
        const limits = yield* Fiber.join(firstRead);
        expect(limits.windows).toMatchObject([
          { id: "gemini-5h", kind: "session", usedPercent: 75 },
          {
            id: "3p-weekly",
            kind: "weekly",
            usedPercent: 50,
            resetsAt: "2026-12-01T12:00:00.000Z",
          },
        ]);
        yield* TestClock.adjust("14 minutes");
        const restarted = (yield* makeReader)(null);
        expect(yield* restarted).toEqual(limits);
        expect(calls).toBe(1);

        yield* fs.writeFileString(token, "second account fixture");
        expect((yield* restarted).windows).toEqual([]);
        expect(calls).toBe(1);
        yield* TestClock.adjust("1 minute");
        code = 1;
        expect((yield* restarted).unavailable?.reason).toBe("probeFailed");
        yield* TestClock.adjust("29 minutes");
        expect((yield* restarted).unavailable?.reason).toBe("probeFailed");
        expect(calls).toBe(2);
        yield* TestClock.adjust("1 minute");
        code = 0;
        expect((yield* restarted).windows).toEqual(limits.windows);
        expect(calls).toBe(3);
      }),
  );
});
