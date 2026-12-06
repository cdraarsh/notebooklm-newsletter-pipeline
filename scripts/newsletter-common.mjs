#!/usr/bin/env node

import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { config as loadDotenv, parse as parseDotenv } from "dotenv";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = resolve(SCRIPT_DIR, "..");
const DEFAULT_GMAIL_ARGS = ["-y", "@gongrzhe/server-gmail-autoauth-mcp@1.1.11"];
const MEDIA_NAME = /^newsletter-\d{4}-\d{2}-\d{2}\.(?:m4a|mp3|mp4)$/;
// ponytail: the pinned Gmail MCP exposes no page token; fail at its maximum instead of truncating.
export const MAX_NEWSLETTERS_PER_DAY = 500;

export const EDITABLE_ENV_KEYS = Object.freeze([
  "RECIPIENT_EMAIL",
  "NOTEBOOK_URL",
  "GMAIL_LABELS",
  "NOTEBOOK_RESET_CONFIRMED",
  "NOTEBOOK_RESET_NOTEBOOK_ID",
  "NEWSLETTER_STATE_DIR",
  "AUDIO_DIR",
  "GMAIL_MCP_COMMAND",
  "GMAIL_MCP_ARGS_JSON",
  "RCLONE_REMOTE",
  "DRIVE_FOLDER",
  "YOUTUBE_MCP_COMMAND",
  "YOUTUBE_CLIENT_SECRET_FILE",
  "YOUTUBE_WORKING_DIR",
  "YOUTUBE_CHANNEL_ID",
]);
export const DASHBOARD_EDITABLE_KEYS = EDITABLE_ENV_KEYS;

export function loadRootEnv(env = process.env) {
  loadDotenv({
    path: resolve(ROOT_DIR, ".env"),
    processEnv: env,
    override: true,
  });
  return env;
}

export function ensureDir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}

export function formatLocalDate(date = new Date(), timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map(({ type, value }) => [type, value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

export const localDateKey = formatLocalDate;

export function shiftLocalDate(dateString, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) throw new Error(`Invalid newsletter date: ${dateString}`);
  const [, year, month, day] = match.map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

export function newsletterDate(now = new Date(), today = false) {
  const localToday = formatLocalDate(now);
  return today ? localToday : shiftLocalDate(localToday, -1);
}

export function dateRange(dateString) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) throw new Error(`Invalid newsletter date: ${dateString}`);
  const [, year, month, day] = match.map(Number);
  const start = new Date(year, month - 1, day);
  if (
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== day
  ) {
    throw new Error(`Invalid newsletter date: ${dateString}`);
  }
  return {
    display: dateString,
    start,
    end: new Date(year, month - 1, day + 1),
  };
}

export function getNewsletterDateInfo({
  today = false,
  now = new Date(),
  date,
} = {}) {
  const display = date || newsletterDate(now, today);
  const range = dateRange(display);
  return {
    newsletterDate: display,
    queryAfter: Math.floor(range.start.getTime() / 1000),
    queryBefore: Math.floor(range.end.getTime() / 1000),
  };
}

export function withinScheduledWindow(date = new Date()) {
  const hour = date.getHours();
  return hour >= 10 && hour <= 21;
}

export function parseCommandArgsJson(
  rawValue,
  fallback = [],
  name = "command arguments",
) {
  if (!rawValue) return [...fallback];
  let parsed;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    throw new Error(`${name} must be a JSON array of strings.`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.some((value) => typeof value !== "string")
  ) {
    throw new Error(`${name} must be a JSON array of strings.`);
  }
  return [...parsed];
}

export function parseCommandArgs(rawValue, name = "command arguments") {
  return parseCommandArgsJson(rawValue, [], name);
}

export function parseOAuthClientRedirectUri(content) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("The YouTube OAuth client JSON has no valid redirect URI.");
  }
  const client = parsed.installed || parsed.web;
  const redirectUri = client?.redirect_uris?.[0];
  if (typeof redirectUri !== "string" || !/^https?:\/\//.test(redirectUri)) {
    throw new Error("The YouTube OAuth client JSON has no valid redirect URI.");
  }
  return redirectUri;
}

export function assertMatchingOAuthRedirectUri(startedWith, configured) {
  if (startedWith !== configured) {
    throw new Error(
      "The YouTube OAuth redirect URI changed after authorization started. Restart authentication.",
    );
  }
}

export function parseYouTubeHelperArgs(argv) {
  if (argv[0] === "--test-upload") {
    if (
      argv.length !== 2 ||
      !argv[1] ||
      argv[1].length > 4096 ||
      /[\0\r\n]/.test(argv[1])
    ) {
      throw new Error("Pass exactly one test MP4 path after --test-upload.");
    }
    return { mode: "upload", file: argv[1] };
  }
  if (
    argv.length > 1 ||
    (argv[0] && (argv[0].length > 4096 || /[\0\r\n]/.test(argv[0])))
  ) {
    throw new Error("Pass at most one valid YouTube authorization code.");
  }
  return argv[0] ? { mode: "code", code: argv[0] } : { mode: "authenticate" };
}

function resolveConfiguredPath(value, rootDir = ROOT_DIR) {
  return isAbsolute(value) ? resolve(value) : resolve(rootDir, value);
}

function pathIsWithin(base, target) {
  const pathFromBase = relative(base, target);
  return (
    pathFromBase === "" ||
    (pathFromBase !== ".." &&
      !pathFromBase.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromBase))
  );
}

export function assertSafeConfiguredPaths(config, rootDir = ROOT_DIR) {
  const ignoredStateDir = resolve(rootDir, ".newsletter");
  for (const [name, path] of [
    ["NEWSLETTER_STATE_DIR", config.stateDir],
    ["AUDIO_DIR", config.audioDir],
  ]) {
    if (pathIsWithin(rootDir, path) && !pathIsWithin(ignoredStateDir, path)) {
      throw new Error(
        `${name} must be inside .newsletter or outside the repository.`,
      );
    }
  }
  for (const [name, path] of [
    ["YOUTUBE_CLIENT_SECRET_FILE", config.youtubeClientSecretFile],
    ["YOUTUBE_WORKING_DIR", config.youtubeWorkingDir],
  ]) {
    if (path && pathIsWithin(rootDir, path)) {
      throw new Error(`${name} must be outside the repository.`);
    }
  }
}

export function getStatePaths(env = process.env, rootDir = ROOT_DIR) {
  const stateDir = resolveConfiguredPath(
    env.NEWSLETTER_STATE_DIR || ".newsletter",
    rootDir,
  );
  const audioDir = resolveConfiguredPath(
    env.AUDIO_DIR || join(stateDir, "media"),
    rootDir,
  );
  const logsDir = join(stateDir, "logs");
  const historyDir = join(stateDir, "history");
  return {
    stateDir,
    audioDir,
    logsDir,
    historyDir,
    logFile: join(logsDir, "newsletter.log"),
    lockFile: join(stateDir, "newsletter.lock"),
  };
}

export function stampPath(historyDir, date) {
  return join(historyDir, `${date}.json`);
}

export function mediaBaseName(date, extension) {
  return `newsletter-${date}${extension}`;
}

export function readHistoryEntry(historyDir, date) {
  try {
    return JSON.parse(readFileSync(stampPath(historyDir, date), "utf8"));
  } catch {
    return null;
  }
}

function writeAtomicJson(destination, payload) {
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporary, destination);
}

export function writeHistoryEntry(historyDir, date, entry) {
  ensureDir(historyDir);
  writeAtomicJson(stampPath(historyDir, date), {
    date,
    newsletterDate: date,
    ...entry,
  });
}

function deliveryPath(historyDir, date) {
  return join(historyDir, `${date}.delivery.json`);
}

export function readDeliveryState(historyDir, date) {
  try {
    const { status } = JSON.parse(
      readFileSync(deliveryPath(historyDir, date), "utf8"),
    );
    if (status === "sending" || status === "confirmed") return status;
    throw new Error("Unrecognized delivery status.");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new Error(
      "The local delivery record is unreadable. Check Gmail Sent before retrying.",
    );
  }
}

export function writeDeliveryState(historyDir, date, status) {
  writeAtomicJson(deliveryPath(historyDir, date), { status });
}

export function clearDeliveryState(historyDir, date) {
  rmSync(deliveryPath(historyDir, date), { force: true });
}

export function listHistoryEntries(historyDir) {
  try {
    return readdirSync(historyDir)
      .filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file))
      .sort()
      .reverse()
      .map((file) => readHistoryEntry(historyDir, file.slice(0, 10)))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderMarkdownToSafeHtml(markdown) {
  let html = escapeHtml(markdown ?? "")
    .replace(/^### (.+)$/gm, "<h3>$1</h3>")
    .replace(/^## (.+)$/gm, "<h2>$1</h2>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/\[(\d+(?:,\s*\d+)*)\]/g, "<sup>[$1]</sup>")
    .replace(/^---$/gm, "<hr>")
    .replace(/^(?:\*|-) (.+)$/gm, "<li>$1</li>");
  html = html.replace(/((?:<li>.+<\/li>\n?)+)/g, "<ul>$1</ul>");
  return html
    .split(/\n{2,}/)
    .map((block) =>
      /^<(?:h[23]|ul|hr|li)/.test(block)
        ? block
        : `<p>${block.replace(/\n/g, "<br>")}</p>`,
    )
    .join("\n");
}

export const markdownToHtml = renderMarkdownToSafeHtml;

export function parseEnvFile(content) {
  return parseDotenv(content);
}

function quoteEnvValue(key, value) {
  const representations = [`"${value}"`, `'${value}'`, `\`${value}\``, value];
  const quoted = representations.find(
    (candidate) => parseDotenv(`${key}=${candidate}`)[key] === value,
  );
  if (quoted === undefined) {
    throw new Error(`${key} cannot be represented in the .env file.`);
  }
  return quoted;
}

// Match complete dotenv assignments so a line inside a quoted multiline value
// is never mistaken for a separate setting. Capture comments outside the value.
const ENV_ASSIGNMENT =
  /^([ \t]*(?:export[ \t]+)?([\w.-]+)(?:[ \t]*=[ \t]*?|:[ \t]+?))([ \t]*'(?:\\'|[^'])*'|[ \t]*"(?:\\"|[^"])*"|[ \t]*`(?:\\`|[^`])*`|[^#\r\n]*?)?([ \t]*(?:#[^\r\n]*)?)$/gm;

function validateEnvUpdate(key, value, allowed) {
  if (!allowed.has(key)) throw new Error(`${key} is not editable.`);
  if (typeof value !== "string") throw new Error(`${key} must be a string.`);
  if (value.length > 4096 || /[\0\r\n]/.test(value)) {
    throw new Error(`${key} contains an invalid value.`);
  }
}

export function patchEnvFileContent(
  content,
  updates,
  editableKeys = EDITABLE_ENV_KEYS,
) {
  const allowed = new Set(editableKeys);
  for (const [key, value] of Object.entries(updates))
    validateEnvUpdate(key, value, allowed);

  const current = parseDotenv(content);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const normalized = content.replace(/\r\n?/g, "\n");
  const assignments = new Map();
  for (const match of normalized.matchAll(ENV_ASSIGNMENT)) {
    assignments.set(match[2], match);
  }
  const replacements = new Map();
  const newAssignments = [];
  for (const [key, value] of Object.entries(updates)) {
    if (Object.hasOwn(current, key) && current[key] === value) continue;
    const assignment = assignments.get(key);
    const quoted = quoteEnvValue(key, value);
    if (assignment) {
      const [, prefix, , , suffix] = assignment;
      replacements.set(assignment.index, `${prefix}${quoted}${suffix}`);
    } else {
      newAssignments.push(`${key}=${quoted}`);
    }
  }
  if (!replacements.size && !newAssignments.length) return content;

  let updated = normalized.replace(ENV_ASSIGNMENT, (line, ...groups) => {
    const offset = groups.at(-2);
    return replacements.get(offset) ?? line;
  });
  if (newAssignments.length) {
    if (updated && !updated.endsWith("\n")) updated += "\n";
    updated += `${newAssignments.join("\n")}\n`;
  }

  const expected = { ...current, ...updates };
  const actual = parseDotenv(updated);
  if (
    Object.keys(actual).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([key, value]) => actual[key] !== value)
  ) {
    throw new Error(
      "The settings could not be saved without changing other .env values.",
    );
  }
  return updated.replace(/\n/g, newline);
}

export const patchEnvText = patchEnvFileContent;

export function getEditableEnv(env) {
  return Object.fromEntries(
    EDITABLE_ENV_KEYS.map((key) => [key, env[key] || ""]),
  );
}

export async function resolveMediaPath(audioDir, requestedPath) {
  const segments = Array.isArray(requestedPath)
    ? requestedPath
    : [requestedPath];
  if (segments.length !== 1 || !MEDIA_NAME.test(segments[0] || "")) {
    throw new Error("Invalid media path.");
  }
  const base = await realpath(audioDir);
  const target = resolve(audioDir, segments[0]);
  if (dirname(target) !== resolve(audioDir))
    throw new Error("Invalid media path.");
  const stats = await lstat(target);
  if (!stats.isFile() || stats.isSymbolicLink())
    throw new Error("Forbidden media path.");
  const actual = await realpath(target);
  if (dirname(actual) !== base) throw new Error("Forbidden media path.");
  return actual;
}

const REDACTED_FLAGS = new Set([
  "--text",
  "--url",
  "-client_secret_file",
  "--client-secret",
]);

export function redactCommandArgs(args) {
  let redactNext = false;
  return args.map((arg) => {
    if (redactNext) {
      redactNext = false;
      return "<redacted>";
    }
    if (REDACTED_FLAGS.has(arg)) redactNext = true;
    return arg;
  });
}

export function redactSensitiveText(value) {
  return String(value)
    .replace(
      /("(?:access_token|refresh_token|client_secret|authorization|cookie|token)"\s*:\s*")[^"]+/gi,
      "$1<redacted>",
    )
    .replace(
      /((?:access_token|refresh_token|client_secret|authorization|code|token)=)[^&\s]+/gi,
      "$1<redacted>",
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1<redacted>");
}

export function readLock(lockFile) {
  try {
    return JSON.parse(readFileSync(lockFile, "utf8"));
  } catch {
    return null;
  }
}

export function createExclusiveLock(lockFile, payload) {
  ensureDir(dirname(lockFile));
  const descriptor = openSync(lockFile, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(payload)}\n`, "utf8");
  } finally {
    closeSync(descriptor);
  }
}

export function registerLockWorker(lockFile, token, workerPid) {
  const lock = readLock(lockFile);
  if (lock?.token !== token) {
    throw new Error("Lost the newsletter lock before worker startup.");
  }
  writeAtomicJson(lockFile, { ...lock, workerPid });
}

export function isPidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function notebookIdFromUrl(value) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      !["notebooklm.google.com", "notebooklm.cloud.google.com"].includes(
        url.hostname,
      )
    ) {
      return "";
    }
    const segments = url.pathname.split("/").filter(Boolean);
    return segments.at(-1) || "";
  } catch {
    return "";
  }
}

export function buildYouTubeArgs(env = process.env, rootDir = ROOT_DIR) {
  if (!env.YOUTUBE_CLIENT_SECRET_FILE || !env.YOUTUBE_WORKING_DIR) return [];
  return [
    "-client_secret_file",
    resolveConfiguredPath(env.YOUTUBE_CLIENT_SECRET_FILE, rootDir),
    "-working_dir",
    resolveConfiguredPath(env.YOUTUBE_WORKING_DIR, rootDir),
  ];
}

export function parsePipelineConfig(env = process.env, rootDir = ROOT_DIR) {
  const paths = getStatePaths(env, rootDir);
  const recipients = (env.RECIPIENT_EMAIL || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const notebookUrl = (env.NOTEBOOK_URL || "").trim();
  const gmailLabel = (env.GMAIL_LABELS || "newsletters").trim();
  const warnings = [];

  const driveValues = [env.RCLONE_REMOTE, env.DRIVE_FOLDER].filter(Boolean);
  const driveEnabled =
    driveValues.length === 2 && !env.RCLONE_REMOTE.includes(":");
  if (driveValues.length > 0 && !driveEnabled) {
    warnings.push(
      "Drive disabled: set valid RCLONE_REMOTE and DRIVE_FOLDER values, or leave both empty.",
    );
  }

  const youtubeValues = [
    env.YOUTUBE_MCP_COMMAND,
    env.YOUTUBE_CLIENT_SECRET_FILE,
    env.YOUTUBE_WORKING_DIR,
    env.YOUTUBE_CHANNEL_ID,
  ].filter(Boolean);
  const youtubeEnabled =
    youtubeValues.length === 4 &&
    /^UC[A-Za-z0-9_-]{20,}$/.test(env.YOUTUBE_CHANNEL_ID);
  if (youtubeValues.length > 0 && !youtubeEnabled) {
    warnings.push(
      "YouTube disabled: set YOUTUBE_MCP_COMMAND, YOUTUBE_CLIENT_SECRET_FILE, YOUTUBE_WORKING_DIR, and a valid YOUTUBE_CHANNEL_ID, or leave all four empty.",
    );
  }

  const youtubeArgs = buildYouTubeArgs(env, rootDir);
  const youtubeClientSecretFile = env.YOUTUBE_CLIENT_SECRET_FILE
    ? resolveConfiguredPath(env.YOUTUBE_CLIENT_SECRET_FILE, rootDir)
    : "";
  const youtubeWorkingDir = env.YOUTUBE_WORKING_DIR
    ? resolveConfiguredPath(env.YOUTUBE_WORKING_DIR, rootDir)
    : "";
  return {
    ...paths,
    recipients,
    notebookUrl,
    notebookId: notebookIdFromUrl(notebookUrl),
    gmailCommand: (env.GMAIL_MCP_COMMAND || "npx").trim(),
    gmailArgs: parseCommandArgsJson(
      env.GMAIL_MCP_ARGS_JSON,
      DEFAULT_GMAIL_ARGS,
      "GMAIL_MCP_ARGS_JSON",
    ),
    gmailLabel,
    gmailLabels: gmailLabel,
    notebookResetConfirmed: env.NOTEBOOK_RESET_CONFIRMED === "true",
    notebookResetNotebookId: (env.NOTEBOOK_RESET_NOTEBOOK_ID || "").trim(),
    driveEnabled,
    driveRemote: env.RCLONE_REMOTE || "",
    driveFolder: env.DRIVE_FOLDER || "",
    drive: {
      enabled: driveEnabled,
      remote: env.RCLONE_REMOTE || "",
      folder: env.DRIVE_FOLDER || "",
    },
    youtubeEnabled,
    youtubeCommand: env.YOUTUBE_MCP_COMMAND || "",
    youtubeArgs,
    youtubeChannelId: env.YOUTUBE_CHANNEL_ID || "",
    youtubeWorkingDir,
    youtubeClientSecretFile,
    youtube: {
      enabled: youtubeEnabled,
      command: env.YOUTUBE_MCP_COMMAND || "",
      args: youtubeArgs,
      channelId: env.YOUTUBE_CHANNEL_ID || "",
      workingDir: youtubeWorkingDir,
      clientSecretFile: youtubeClientSecretFile,
    },
    warnings,
  };
}

export function assertRequiredPipelineConfig(config, rootDir = ROOT_DIR) {
  if (!config.recipients.length)
    throw new Error("RECIPIENT_EMAIL is required.");
  if (
    config.recipients.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  ) {
    throw new Error("RECIPIENT_EMAIL contains an invalid address.");
  }
  if (!config.notebookUrl || !config.notebookId) {
    throw new Error("NOTEBOOK_URL must be a valid NotebookLM notebook URL.");
  }
  if (!config.gmailCommand)
    throw new Error("GMAIL_MCP_COMMAND cannot be empty.");
  if (
    !config.gmailLabel ||
    config.gmailLabel.length > 100 ||
    /[\0\r\n]/.test(config.gmailLabel)
  ) {
    throw new Error("GMAIL_LABELS contains an invalid label.");
  }
  if (!config.notebookResetConfirmed) {
    throw new Error(
      "Set NOTEBOOK_RESET_CONFIRMED=true only after confirming the notebook is dedicated and disposable.",
    );
  }
  if (config.notebookResetNotebookId !== config.notebookId) {
    throw new Error(
      "NOTEBOOK_RESET_NOTEBOOK_ID must exactly match the dedicated notebook ID in NOTEBOOK_URL.",
    );
  }
  assertSafeConfiguredPaths(config, rootDir);
  return config;
}

/** @param {Record<string, string | undefined>} [env] */
export function loadNewsletterConfig(env = process.env, rootDir = ROOT_DIR) {
  return assertRequiredPipelineConfig(
    parsePipelineConfig(env, rootDir),
    rootDir,
  );
}

export function gmailLabelQuery(label) {
  return `label:"${label.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function assertCompleteNewsletterSet(
  count,
  date,
  limit = MAX_NEWSLETTERS_PER_DAY,
) {
  if (count >= limit) {
    throw new Error(
      `Gmail returned the ${limit}-message safety limit; narrow the label/date so the digest cannot omit messages.`,
    );
  }
  if (count === 0) {
    throw new Error(
      `No newsletters found for ${date}; a scheduled run will retry later.`,
    );
  }
  return count;
}
