import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("..", import.meta.url));

test(
  "delivers through the real runner, worker and MCP transport",
  { skip: process.platform === "win32" },
  (t) => {
    // No .env is copied. The only executable NotebookLM provider is the fixture.
    const project = mkdtempSync(join(tmpdir(), "newsletter cli fixture "));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const bin = join(project, "bin");
    const mailbox = join(project, "mailbox.jsonl");
    const runner = join(project, "scripts", "newsletter-runner.mjs");
    mkdirSync(bin);
    cpSync(join(source, "scripts"), join(project, "scripts"), {
      recursive: true,
    });
    symlinkSync(
      join(source, "node_modules"),
      join(project, "node_modules"),
      "dir",
    );
    copyFileSync(
      join(source, "tests", "fixtures", "notebook-cli.mjs"),
      join(bin, "nlm"),
    );
    chmodSync(join(bin, "nlm"), 0o700);

    const env = {
      PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(
        delimiter,
      ),
      RECIPIENT_EMAIL: "fixture@example.com",
      NOTEBOOK_URL: "https://notebooklm.google.com/notebook/test-notebook",
      NOTEBOOK_RESET_CONFIRMED: "true",
      NOTEBOOK_RESET_NOTEBOOK_ID: "test-notebook",
      GMAIL_MCP_COMMAND: process.execPath,
      GMAIL_MCP_ARGS_JSON: JSON.stringify([
        join(source, "tests", "fixtures", "gmail-stdio.mjs"),
        mailbox,
      ]),
    };
    const run = () =>
      execFileSync(process.execPath, [runner, "--today"], {
        cwd: project,
        env,
        encoding: "utf8",
        timeout: 15_000,
      });

    assert.match(run(), /\[pipeline\] Done/);
    const message = JSON.parse(readFileSync(mailbox, "utf8"));
    const date = message.subject.match(
      /^Newsletter Digest - (\d{4}-\d{2}-\d{2})$/,
    )?.[1];
    assert.ok(date);
    assert.deepEqual(message.to, ["fixture@example.com"]);
    assert.match(message.htmlBody, /City Desk publishes a Friday calendar/);
    assert.equal(
      JSON.parse(
        readFileSync(
          join(project, ".newsletter", "history", `${date}.json`),
          "utf8",
        ),
      ).success,
      true,
    );

    run();
    assert.equal(readFileSync(mailbox, "utf8").trim().split("\n").length, 1);
  },
);
