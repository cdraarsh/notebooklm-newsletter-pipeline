import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  parseRunnerArgs,
  runNewsletter,
} from "../scripts/newsletter-runner.mjs";

function makeEnv(stateDir, overrides = {}) {
  return {
    RECIPIENT_EMAIL: "reader@example.com",
    NOTEBOOK_URL: "https://notebooklm.google.com/notebook/notebook-id",
    NOTEBOOK_RESET_CONFIRMED: "true",
    NOTEBOOK_RESET_NOTEBOOK_ID: "notebook-id",
    NEWSLETTER_STATE_DIR: stateDir,
    ...overrides,
  };
}

function tempState() {
  return mkdtempSync(join(tmpdir(), "newsletter runner state "));
}

test("parses supported runner flags and rejects unknown arguments", () => {
  assert.deepEqual(parseRunnerArgs(["--today", "--force", "--scheduled"]), {
    today: true,
    force: true,
    scheduled: true,
    check: false,
    reconcile: null,
  });
  assert.throws(() => parseRunnerArgs(["--unknown"]), /Unknown argument/);
});

test("records success, skips repeats, and lets force rerun the same newsletter date", async () => {
  const stateDir = tempState();
  const env = makeEnv(stateDir);
  const now = new Date(2026, 6, 24, 12);
  let calls = 0;
  const execute = async ({ date }) => {
    calls += 1;
    assert.equal(date, "2026-07-23");
    return 0;
  };

  assert.equal(
    (await runNewsletter({ env, now, options: parseRunnerArgs([]), execute }))
      .status,
    "done",
  );
  assert.equal(
    (await runNewsletter({ env, now, options: parseRunnerArgs([]), execute }))
      .status,
    "already-done",
  );
  assert.equal(
    (
      await runNewsletter({
        env,
        now,
        options: parseRunnerArgs(["--force"]),
        execute,
      })
    ).status,
    "done",
  );
  assert.equal(calls, 2);
  const history = JSON.parse(
    readFileSync(join(stateDir, "history", "2026-07-23.json"), "utf8"),
  );
  assert.equal(history.date, "2026-07-23");
  assert.equal(history.status, "done");
});

test("does not stamp a failed execution as successful", async () => {
  const stateDir = tempState();
  const result = await runNewsletter({
    env: makeEnv(stateDir),
    now: new Date(2026, 6, 24, 12),
    options: parseRunnerArgs([]),
    execute: async () => 9,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 9);
  const history = JSON.parse(
    readFileSync(join(stateDir, "history", "2026-07-23.json"), "utf8"),
  );
  assert.equal(history.success, false);
});

test("records a child-process start failure and releases the lock", async () => {
  const stateDir = tempState();
  const result = await runNewsletter({
    env: makeEnv(stateDir),
    now: new Date(2026, 6, 24, 12),
    options: parseRunnerArgs([]),
    execute: async () => {
      throw new Error("spawn failed");
    },
  });
  assert.equal(result.status, "failed");
  assert.equal(existsSync(join(stateDir, "newsletter.lock")), false);
  const history = JSON.parse(
    readFileSync(join(stateDir, "history", "2026-07-23.json"), "utf8"),
  );
  assert.equal(history.status, "failed");
});

test("rejects active locks even when forced", async () => {
  const stateDir = tempState();
  const env = makeEnv(stateDir);
  await runNewsletter({
    env,
    now: new Date(2026, 6, 24, 12),
    options: parseRunnerArgs([]),
    execute: async () => {
      writeFileSync(
        join(stateDir, "newsletter.lock"),
        JSON.stringify({
          pid: process.pid,
          token: String(process.pid),
          startedAt: new Date().toISOString(),
          date: "2026-07-23",
        }),
      );
      return 1;
    },
  });
  await assert.rejects(
    runNewsletter({
      env,
      now: new Date(),
      options: parseRunnerArgs(["--force"]),
      execute: async () => 0,
    }),
    /already running/,
  );
});

test("never bypasses an old lock while its process is still active", async () => {
  const stateDir = tempState();
  const env = makeEnv(stateDir);
  writeFileSync(
    join(stateDir, "newsletter.lock"),
    JSON.stringify({
      pid: process.pid,
      token: String(process.pid),
      startedAt: "2020-01-01T00:00:00.000Z",
      date: "2026-07-23",
    }),
  );
  await assert.rejects(
    runNewsletter({
      env,
      now: new Date(2026, 6, 24, 12),
      options: parseRunnerArgs(["--force"]),
      execute: async () => 0,
    }),
    /already running/,
  );
});

test("removes stale locks and continues", async () => {
  const stateDir = tempState();
  const env = makeEnv(stateDir);
  const lock = join(stateDir, "newsletter.lock");
  writeFileSync(
    lock,
    JSON.stringify({
      pid: 99999999,
      token: String(99999999),
      startedAt: "2020-01-01T00:00:00.000Z",
      date: "2026-07-23",
    }),
  );
  const result = await runNewsletter({
    env,
    now: new Date(2026, 6, 24, 12),
    options: parseRunnerArgs([]),
    execute: async () => 0,
  });
  assert.equal(result.status, "done");
  assert.equal(existsSync(lock), false);
});

test("scheduled mode runs hourly only from 10:00 through 21:59 local time", async () => {
  for (const [hour, expected] of [
    [9, "outside-window"],
    [10, "done"],
    [21, "done"],
    [22, "outside-window"],
  ]) {
    const stateDir = tempState();
    const result = await runNewsletter({
      env: makeEnv(stateDir),
      now: new Date(2026, 6, 24, hour),
      options: parseRunnerArgs(["--scheduled"]),
      execute: async () => 0,
    });
    assert.equal(result.status, expected);
  }
});

test("authentication checks are not suppressed by the scheduled time window", async () => {
  const stateDir = tempState();
  const result = await runNewsletter({
    env: makeEnv(stateDir),
    now: new Date(2026, 6, 24, 2),
    options: parseRunnerArgs(["--scheduled", "--check"]),
    execute: async ({ check }) => {
      assert.equal(check, true);
      return 0;
    },
  });
  assert.equal(result.status, "checked");
});

test("today mode stamps the invocation's local calendar date", async () => {
  const stateDir = tempState();
  const result = await runNewsletter({
    env: makeEnv(stateDir),
    now: new Date(2026, 6, 24, 12),
    options: parseRunnerArgs(["--today"]),
    execute: async ({ date }) => {
      assert.equal(date, "2026-07-24");
      return 0;
    },
  });
  assert.equal(result.date, "2026-07-24");
});

test("authentication checks use the same lock but never write history", async () => {
  const stateDir = tempState();
  const result = await runNewsletter({
    env: makeEnv(stateDir),
    now: new Date(2026, 6, 24, 12),
    options: parseRunnerArgs(["--check"]),
    execute: async ({ check }) => {
      assert.equal(check, true);
      return 0;
    },
  });
  assert.equal(result.status, "checked");
  assert.equal(existsSync(join(stateDir, "history", "2026-07-23.json")), false);
});

test("fails before execution when required authentication configuration is missing", async () => {
  let called = false;
  await assert.rejects(
    runNewsletter({
      env: { NEWSLETTER_STATE_DIR: tempState() },
      now: new Date(2026, 6, 24, 12),
      options: parseRunnerArgs([]),
      execute: async () => {
        called = true;
        return 0;
      },
    }),
    /RECIPIENT_EMAIL/,
  );
  assert.equal(called, false);
});

test("fails closed when a lock publication or recovery is in progress", async () => {
  const stateDir = tempState();
  const lock = join(stateDir, "newsletter.lock");
  const acquisition = `${lock}.acquiring`;
  writeFileSync(acquisition, "");
  writeFileSync(lock, "");
  const attempt = () =>
    runNewsletter({
      env: makeEnv(stateDir),
      now: new Date(2026, 6, 24, 12),
      options: parseRunnerArgs(["--force"]),
      execute: async () => assert.fail("The notebook runner must not start."),
    });
  await assert.rejects(attempt(), /already running or acquiring/);
  assert.equal(existsSync(acquisition), true);
  assert.equal(existsSync(lock), true);
});

test("holds a malformed lock for operator recovery", async () => {
  const stateDir = tempState();
  const lock = join(stateDir, "newsletter.lock");
  writeFileSync(lock, "");
  await assert.rejects(
    runNewsletter({
      env: makeEnv(stateDir),
      now: new Date(2026, 6, 24, 12),
      execute: async () => assert.fail("The notebook runner must not start."),
    }),
    /lock is unreadable/,
  );
  assert.equal(existsSync(lock), true);
  assert.equal(existsSync(`${lock}.acquiring`), false);
});

test(
  "a second process cannot execute the same date during or after completion",
  { timeout: 5000 },
  async (t) => {
    const stateDir = tempState();
    const env = makeEnv(stateDir);
    const runner = new URL("../scripts/newsletter-runner.mjs", import.meta.url);
    const now = new Date(2026, 6, 24, 12);
    const program = `
    import { runNewsletter } from ${JSON.stringify(runner.href)};
    const result = await runNewsletter({
      env: ${JSON.stringify(env)},
      now: new Date(${now.getTime()}),
      execute: async () => {
        process.stdout.write("locked");
        await new Promise((resolve) => process.stdin.once("end", resolve).resume());
        return 0;
      },
    });
    process.exitCode = result.exitCode;
  `;
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", program],
      {
        stdio: ["pipe", "pipe", "inherit"],
        env: { PATH: process.env.PATH },
      },
    );
    t.after(() => child.kill());
    const exited = once(child, "exit");

    assert.equal(String((await once(child.stdout, "data"))[0]), "locked");
    const contender = () =>
      runNewsletter({
        env,
        now,
        execute: async () =>
          assert.fail("The contender must not execute the pipeline."),
      });
    await assert.rejects(contender(), /already running/);
    child.stdin.end();
    assert.equal((await exited)[0], 0);
    assert.equal((await contender()).status, "already-done");
  },
);

test("a failed forced rerun preserves the earlier confirmed delivery", async () => {
  const stateDir = tempState();
  const env = makeEnv(stateDir);
  const now = new Date(2026, 6, 24, 12);
  const run = (flags, execute) =>
    runNewsletter({
      env,
      now,
      options: parseRunnerArgs(flags),
      execute,
    });

  assert.equal((await run([], async () => 0)).status, "done");
  assert.equal((await run(["--force"], async () => 1)).status, "failed");
  const scheduled = await run(["--scheduled"], async () =>
    assert.fail("Already delivered."),
  );
  assert.equal(scheduled.status, "already-done");
});

test("rejects stale-owner recovery until the registered worker exits", async () => {
  const stateDir = tempState();
  const env = makeEnv(stateDir);
  const lock = join(stateDir, "newsletter.lock");
  writeFileSync(
    lock,
    JSON.stringify({
      pid: 99999999,
      workerPid: process.pid,
      token: "worker-fixture",
      startedAt: "2020-01-01T00:00:00.000Z",
      date: "2026-07-23",
    }),
  );
  await assert.rejects(
    runNewsletter({
      env,
      now: new Date(2026, 6, 24, 12),
      execute: async () => assert.fail("The previous worker is still active."),
    }),
    /already running/,
  );
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).workerPid, process.pid);
});

test("the worker rejects startup without its runner IPC channel", async () => {
  const worker = fileURLToPath(
    new URL("../scripts/daily-newsletter-pipeline.mjs", import.meta.url),
  );
  const child = spawn(process.execPath, [worker, "--check"], {
    stdio: ["ignore", "ignore", "pipe"],
    env: { PATH: process.env.PATH },
  });
  let diagnostic = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    diagnostic += chunk;
  });
  assert.equal((await once(child, "close"))[0], 1);
  assert.match(diagnostic, /through the newsletter runner/);
});
