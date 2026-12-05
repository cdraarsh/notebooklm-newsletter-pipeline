#!/usr/bin/env node

import { appendFileSync, existsSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROOT_DIR,
  createExclusiveLock,
  ensureDir,
  isPidRunning,
  loadNewsletterConfig,
  loadRootEnv,
  newsletterDate,
  readHistoryEntry,
  readLock,
  redactSensitiveText,
  registerLockWorker,
  withinScheduledWindow,
  writeHistoryEntry,
} from "./newsletter-common.mjs";

export function parseRunnerArgs(argv) {
  const allowed = new Set(["--today", "--force", "--scheduled", "--check"]);
  const unknown = argv.find((arg) => !allowed.has(arg));
  if (unknown) throw new Error(`Unknown argument: ${unknown}`);
  return {
    today: argv.includes("--today"),
    force: argv.includes("--force"),
    scheduled: argv.includes("--scheduled"),
    check: argv.includes("--check"),
  };
}

function appendLog(logFile, date, message) {
  ensureDir(dirname(logFile));
  appendFileSync(
    logFile,
    `${new Date().toISOString()} [newsletter:${date}] ${message}\n`,
    "utf8",
  );
}

function acquireLock(lockFile, date, now) {
  const token = randomUUID();
  const payload = {
    pid: process.pid,
    token,
    date,
    startedAt: now.toISOString(),
  };
  const acquisitionFile = `${lockFile}.acquiring`;

  try {
    createExclusiveLock(acquisitionFile, payload);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    throw new Error(
      "Newsletter pipeline is already running or acquiring its lock. Check the setup guide if the acquisition file persists.",
    );
  }

  try {
    const prior = readLock(lockFile);
    if (prior && (isPidRunning(prior.pid) || isPidRunning(prior.workerPid))) {
      throw new Error(
        `Newsletter pipeline is already running for ${prior.date || "another date"}.`,
      );
    }
    const removedStale = existsSync(lockFile);
    if (removedStale) {
      // Fail closed on malformed locks or those left by an interrupted older runner.
      if (
        !Number.isInteger(prior?.pid) ||
        prior.pid <= 0 ||
        !prior.token ||
        !Number.isFinite(Date.parse(prior.startedAt))
      ) {
        throw new Error(
          "Newsletter lock is unreadable. See the setup guide for manual recovery.",
        );
      }
      rmSync(lockFile);
    }
    createExclusiveLock(lockFile, payload);
    return { token, removedStale };
  } finally {
    rmSync(acquisitionFile);
  }
}

function releaseLock(lockFile, token) {
  if (readLock(lockFile)?.token === token) rmSync(lockFile, { force: true });
}

export function executePipeline({ date, check, env, logFile, registerWorker }) {
  const script = resolve(ROOT_DIR, "scripts/daily-newsletter-pipeline.mjs");
  const args = [script, "--date", date, ...(check ? ["--check"] : [])];
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    child.stdout.on("data", (chunk) => {
      const safeChunk = redactSensitiveText(chunk);
      process.stdout.write(safeChunk);
      appendFileSync(logFile, safeChunk);
    });
    child.stderr.on("data", (chunk) => {
      const safeChunk = redactSensitiveText(chunk);
      process.stderr.write(safeChunk);
      appendFileSync(logFile, safeChunk);
    });
    child.once("error", reject);
    child.once("close", (code) => resolvePromise(code ?? 1));
    if (!child.pid) return;
    try {
      registerWorker(child.pid);
      child.send("start", (error) => {
        if (error) {
          child.kill();
          reject(error);
        }
      });
    } catch (error) {
      child.kill();
      reject(error);
    }
  });
}

export async function runNewsletter({
  env = process.env,
  now = new Date(),
  options = parseRunnerArgs([]),
  execute = executePipeline,
} = {}) {
  if (options.scheduled && !options.check && !withinScheduledWindow(now)) {
    return {
      status: "outside-window",
      date: newsletterDate(now, options.today),
      exitCode: 0,
    };
  }

  const config = loadNewsletterConfig(env, ROOT_DIR);
  for (const path of [
    config.stateDir,
    config.logsDir,
    config.historyDir,
    config.audioDir,
  ]) {
    ensureDir(path);
  }
  const date = newsletterDate(now, options.today);
  const lock = acquireLock(config.lockFile, date, now);
  let previouslyCompleted = false;
  try {
    const prior = readHistoryEntry(config.historyDir, date);
    previouslyCompleted = prior?.status === "done" || prior?.success === true;
    if (!options.check && !options.force && previouslyCompleted) {
      appendLog(config.logFile, date, "Already completed; skipping.");
      return { status: "already-done", date, exitCode: 0 };
    }

    if (lock.removedStale)
      appendLog(config.logFile, date, "Removed stale lock.");
    appendLog(
      config.logFile,
      date,
      options.check
        ? "Starting read-only authentication check."
        : `Starting${options.force ? " forced" : ""}${options.scheduled ? " scheduled" : ""} run.`,
    );

    const exitCode = await execute({
      date,
      check: options.check,
      env,
      logFile: config.logFile,
      registerWorker: (pid) =>
        registerLockWorker(config.lockFile, lock.token, pid),
    });
    if (exitCode !== 0) {
      if (!options.check && !previouslyCompleted) {
        writeHistoryEntry(config.historyDir, date, {
          status: "failed",
          success: false,
          exitCode,
          completedAt: new Date().toISOString(),
        });
      }
      appendLog(config.logFile, date, `Failed with exit ${exitCode}.`);
      return { status: "failed", date, exitCode };
    }

    if (options.check) {
      appendLog(config.logFile, date, "Authentication check passed.");
      return { status: "checked", date, exitCode: 0 };
    }

    writeHistoryEntry(config.historyDir, date, {
      status: "done",
      success: true,
      forced: options.force,
      completedAt: new Date().toISOString(),
    });
    appendLog(config.logFile, date, "Completed successfully.");
    return { status: "done", date, exitCode: 0 };
  } catch (error) {
    if (!options.check && !previouslyCompleted) {
      writeHistoryEntry(config.historyDir, date, {
        status: "failed",
        success: false,
        exitCode: 1,
        completedAt: new Date().toISOString(),
      });
    }
    appendLog(config.logFile, date, `Failed to start: ${error.message}`);
    return { status: "failed", date, exitCode: 1 };
  } finally {
    releaseLock(config.lockFile, lock.token);
  }
}

async function main() {
  const env = loadRootEnv();
  const options = parseRunnerArgs(process.argv.slice(2));
  const result = await runNewsletter({ env, options });
  if (result.exitCode) process.exitCode = result.exitCode;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[runner] ${error.message}`);
    process.exitCode = 1;
  });
}
