import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { realpath } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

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

const SUPPORTED_MEDIA = new Map([
  [".m4a", "audio/mp4"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
]);
const MEDIA_NAME = /^newsletter-\d{4}-\d{2}-\d{2}\.(?:m4a|mp3|mp4)$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = resolve(webRoot, "..");
const envFile = join(projectRoot, ".env");

function formatLocalDate(date = new Date()) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

function shiftDate(dateString: string, days: number) {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days))
    .toISOString()
    .slice(0, 10);
}

function getScheduledDate() {
  return shiftDate(formatLocalDate(), -1);
}

function stripInlineComment(value: string) {
  let quote = "";
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quote) {
      escaped = true;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = quote === character ? "" : quote || character;
      continue;
    }
    if (
      character === "#" &&
      !quote &&
      (index === 0 || /\s/.test(value[index - 1]))
    ) {
      return value.slice(0, index).trimEnd();
    }
  }
  return value.trim();
}

function parseEnvFile(content: string) {
  const result: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    const raw = stripInlineComment(match[2]);
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        result[key] = JSON.parse(raw) as string;
      } catch {
        result[key] = raw.slice(1, -1);
      }
    } else if (raw.startsWith("'") && raw.endsWith("'")) {
      result[key] = raw.slice(1, -1);
    } else {
      result[key] = raw;
    }
  }
  return result;
}

function readRootEnv() {
  return existsSync(envFile) ? parseEnvFile(readFileSync(envFile, "utf8")) : {};
}

function runtimeEnv() {
  return { ...process.env, ...readRootEnv() };
}

function configuredPath(value: string) {
  return isAbsolute(value) ? resolve(value) : resolve(projectRoot, value);
}

function pathIsWithin(base: string, target: string) {
  const pathFromBase = relative(base, target);
  return (
    pathFromBase === "" ||
    (pathFromBase !== ".." &&
      !pathFromBase.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromBase))
  );
}

function validateConfiguredPaths(env: Record<string, string>) {
  const stateDir = configuredPath(env.NEWSLETTER_STATE_DIR || ".newsletter");
  const audioDir = configuredPath(env.AUDIO_DIR || join(stateDir, "media"));
  const ignoredStateDir = join(projectRoot, ".newsletter");
  for (const [name, path] of [
    ["NEWSLETTER_STATE_DIR", stateDir],
    ["AUDIO_DIR", audioDir],
  ]) {
    if (
      pathIsWithin(projectRoot, path) &&
      !pathIsWithin(ignoredStateDir, path)
    ) {
      throw new Error(
        `${name} must be inside .newsletter or outside the repository.`,
      );
    }
  }
  for (const name of ["YOUTUBE_CLIENT_SECRET_FILE", "YOUTUBE_WORKING_DIR"]) {
    const value = env[name];
    if (value && pathIsWithin(projectRoot, configuredPath(value))) {
      throw new Error(`${name} must be outside the repository.`);
    }
  }
}

function getStatePaths() {
  const env = runtimeEnv();
  const stateDir = configuredPath(env.NEWSLETTER_STATE_DIR || ".newsletter");
  const audioDir = configuredPath(env.AUDIO_DIR || join(stateDir, "media"));
  return {
    stateDir,
    audioDir,
    historyDir: join(stateDir, "history"),
    logFile: join(stateDir, "logs", "newsletter.log"),
    lockFile: join(stateDir, "newsletter.lock"),
  };
}

function readJsonFile<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function isPidRunning(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

interface PipelineLock {
  pid?: number;
  workerPid?: number;
  date?: string;
}

function isLockActive(lock: PipelineLock | null) {
  return Boolean(
    (lock?.pid && isPidRunning(lock.pid)) ||
    (lock?.workerPid && isPidRunning(lock.workerPid)),
  );
}

export function assertLocalRequest(request: Request) {
  if (request.headers.has("forwarded"))
    throw new Error("Proxied dashboard requests are forbidden.");
  const authorities = [
    new URL(request.url).host,
    request.headers.get("host"),
    request.headers.get("x-forwarded-host")?.split(",")[0],
  ].filter(Boolean) as string[];
  const forwardedFor = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((value) => value.trim());
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    .trim();
  if (
    authorities.length < 2 ||
    authorities.some(
      (authority) =>
        !LOOPBACK_HOSTS.has(new URL(`http://${authority}`).hostname),
    ) ||
    forwardedFor?.some((address) => !LOOPBACK_HOSTS.has(address)) ||
    (forwardedProto && forwardedProto !== "http")
  ) {
    throw new Error("Dashboard requests must use localhost.");
  }
}

export function assertSameOriginMutation(request: Request) {
  assertLocalRequest(request);
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  const protocol =
    request.headers.get("x-forwarded-proto")?.split(",")[0] || "http";
  if (!origin || !host || new URL(origin).origin !== `${protocol}://${host}`) {
    throw new Error("Missing or cross-origin mutation request.");
  }
}

export function parseByteRange(header: string | null, size: number) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size === 0) return undefined;
  const suffix = match[1] ? null : Number(match[2]);
  const start = suffix === null ? Number(match[1]) : Math.max(size - suffix, 0);
  const end =
    match[2] && suffix === null
      ? Math.min(Number(match[2]), size - 1)
      : size - 1;
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start <= end &&
    start < size
    ? { start, end }
    : undefined;
}

export type PipelineState = "running" | "done" | "failed" | "pending";

export interface StatusResult {
  state: PipelineState;
  date: string;
  audioFile?: string;
  videoFile?: string;
  logTail?: string;
}

interface HistoryFile {
  date?: string;
  newsletterDate?: string;
  status?: "done" | "failed";
  success?: boolean;
  completedAt?: string;
}

function historyFiles() {
  const { historyDir } = getStatePaths();
  try {
    return readdirSync(historyDir)
      .filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

export function getPipelineState(): StatusResult {
  const paths = getStatePaths();
  const lock = readJsonFile<PipelineLock>(paths.lockFile);
  const active = isLockActive(lock);
  const latestFile = historyFiles()[0];
  const date =
    active && lock?.date
      ? lock.date
      : latestFile?.slice(0, 10) || getScheduledDate();
  const history = readJsonFile<HistoryFile>(
    join(paths.historyDir, `${date}.json`),
  );
  const state: PipelineState = active
    ? "running"
    : history?.status === "done" || history?.success
      ? "done"
      : history?.status === "failed" || history?.success === false
        ? "failed"
        : "pending";

  const audioFile = [`.m4a`, `.mp3`]
    .map((extension) => `newsletter-${date}${extension}`)
    .find((file) => existsSync(join(paths.audioDir, file)));
  const videoFile = `newsletter-${date}.mp4`;
  return {
    state,
    date,
    audioFile,
    videoFile: existsSync(join(paths.audioDir, videoFile))
      ? videoFile
      : undefined,
    logTail: getLogTail(30),
  };
}

export function getLogTail(lines: number) {
  const { logFile } = getStatePaths();
  if (!existsSync(logFile)) return "";
  return readFileSync(logFile, "utf8").split("\n").slice(-lines).join("\n");
}

export function getLogSize() {
  const { logFile } = getStatePaths();
  return existsSync(logFile) ? statSync(logFile).size : 0;
}

export function getLogFrom(offset: number) {
  const { logFile } = getStatePaths();
  if (!existsSync(logFile)) return "";
  const size = statSync(logFile).size;
  const start = Number.isSafeInteger(offset)
    ? Math.min(Math.max(offset, 0), size)
    : size;
  const buffer = Buffer.alloc(size - start);
  const descriptor = openSync(logFile, "r");
  try {
    readSync(descriptor, buffer, 0, buffer.length, start);
  } finally {
    closeSync(descriptor);
  }
  return buffer.toString("utf8");
}

let runningProcess: ReturnType<typeof spawn> | null = null;

export function triggerPipeline(flags: string[] = []) {
  const allowed = new Set(["--today", "--force"]);
  if (flags.some((flag) => !allowed.has(flag)))
    return { pid: 0, error: "Invalid pipeline flag" };

  const lock = readJsonFile<PipelineLock>(getStatePaths().lockFile);
  if (
    (runningProcess?.pid && isPidRunning(runningProcess.pid)) ||
    isLockActive(lock)
  ) {
    return { pid: 0, error: "Pipeline already running" };
  }

  const child = spawn(
    process.execPath,
    [join(projectRoot, "scripts/newsletter-runner.mjs"), ...flags],
    {
      cwd: projectRoot,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, ...readRootEnv() },
      shell: false,
    },
  );
  child.unref();
  runningProcess = child;
  return { pid: child.pid || 0 };
}

export function getHistory() {
  const { historyDir, audioDir } = getStatePaths();
  return historyFiles().map((file) => {
    const date = file.slice(0, 10);
    const history = readJsonFile<HistoryFile>(join(historyDir, file));
    const audioFile = [".m4a", ".mp3"]
      .map((extension) => `newsletter-${date}${extension}`)
      .find((candidate) => existsSync(join(audioDir, candidate)));
    return {
      date,
      status: history?.status || (history?.success ? "done" : "failed"),
      audioFile,
      hasVideo: existsSync(join(audioDir, `newsletter-${date}.mp4`)),
    };
  });
}

function commentSuffix(rawValue: string) {
  const withoutComment = stripInlineComment(rawValue);
  return rawValue.slice(withoutComment.length).match(/\s*#.*$/)?.[0] || "";
}

function patchEnvFileContent(content: string, updates: Record<string, string>) {
  const allowed = new Set<string>(EDITABLE_ENV_KEYS);
  for (const [key, value] of Object.entries(updates)) {
    if (!allowed.has(key)) throw new Error(`${key} is not editable.`);
    if (
      typeof value !== "string" ||
      value.length > 4096 ||
      /[\0\r\n]/.test(value)
    ) {
      throw new Error(`${key} contains an invalid value.`);
    }
  }

  const lines = content.split(/\r?\n/);
  const lastIndex = new Map<string, number>();
  lines.forEach((line, index) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match) lastIndex.set(match[1], index);
  });

  for (const [key, value] of Object.entries(updates)) {
    const index = lastIndex.get(key);
    if (index === undefined) continue;
    const match = /^(\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(.*)$/.exec(lines[index]);
    if (match)
      lines[index] =
        `${match[1]}${JSON.stringify(value)}${commentSuffix(match[2])}`;
  }
  while (lines.at(-1) === "") lines.pop();
  for (const [key, value] of Object.entries(updates)) {
    if (!lastIndex.has(key)) lines.push(`${key}=${JSON.stringify(value)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function readEnvFile() {
  const parsed = readRootEnv();
  return Object.fromEntries(
    EDITABLE_ENV_KEYS.map((key) => [key, parsed[key] || ""]),
  );
}

export function validatePipelineEnv(env: Record<string, string>) {
  const recipients = (env.RECIPIENT_EMAIL || "")
    .split(",")
    .map((value) => value.trim());
  if (
    recipients.some(
      (email) => !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    )
  ) {
    throw new Error("RECIPIENT_EMAIL contains an invalid address.");
  }

  let notebookId = "";
  try {
    const url = new URL(env.NOTEBOOK_URL || "");
    if (
      url.protocol === "https:" &&
      ["notebooklm.google.com", "notebooklm.cloud.google.com"].includes(
        url.hostname,
      )
    ) {
      notebookId = url.pathname.split("/").filter(Boolean).at(-1) || "";
    }
  } catch {}
  if (!notebookId)
    throw new Error("NOTEBOOK_URL must be a valid NotebookLM notebook URL.");

  if (!["true", "false"].includes(env.NOTEBOOK_RESET_CONFIRMED || "")) {
    throw new Error("NOTEBOOK_RESET_CONFIRMED must be true or false.");
  }
  if (
    env.NOTEBOOK_RESET_CONFIRMED === "true" &&
    (env.NOTEBOOK_RESET_NOTEBOOK_ID || "").trim() !== notebookId
  ) {
    throw new Error("NOTEBOOK_RESET_NOTEBOOK_ID must match NOTEBOOK_URL.");
  }
  if (!(env.GMAIL_MCP_COMMAND || "npx").trim()) {
    throw new Error("GMAIL_MCP_COMMAND cannot be empty.");
  }
  const gmailLabel = (env.GMAIL_LABELS || "newsletters").trim();
  if (!gmailLabel || gmailLabel.length > 100 || /[\0\r\n]/.test(gmailLabel)) {
    throw new Error("GMAIL_LABELS contains an invalid label.");
  }
  try {
    const args = JSON.parse(
      env.GMAIL_MCP_ARGS_JSON ||
        '["-y","@gongrzhe/server-gmail-autoauth-mcp@1.1.11"]',
    );
    if (!Array.isArray(args) || args.some((value) => typeof value !== "string"))
      throw new Error();
  } catch {
    throw new Error("GMAIL_MCP_ARGS_JSON must be a JSON array of strings.");
  }
  validateConfiguredPaths(env);
}

export function writeEnvFile(updates: Record<string, string>) {
  const current = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  validatePipelineEnv({ ...readRootEnv(), ...updates });
  const temporary = `${envFile}.${process.pid}.${randomUUID()}.tmp`;
  const mode = existsSync(envFile) ? statSync(envFile).mode & 0o777 : 0o600;
  writeFileSync(temporary, patchEnvFileContent(current, updates), {
    encoding: "utf8",
    mode,
  });
  renameSync(temporary, envFile);
}

export async function resolveMediaFile(requestedSegments: string[]) {
  if (
    requestedSegments.length !== 1 ||
    !MEDIA_NAME.test(requestedSegments[0] || "")
  ) {
    throw new Error("Forbidden");
  }
  const { audioDir } = getStatePaths();
  const base = await realpath(audioDir);
  const target = resolve(audioDir, requestedSegments[0]);
  const stats = lstatSync(target);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error("Forbidden");
  const actual = await realpath(target);
  if (dirname(actual) !== base) throw new Error("Forbidden");
  const mimeType = SUPPORTED_MEDIA.get(extname(actual).toLowerCase());
  if (!mimeType) throw new Error("Unsupported");
  return { actual, mimeType, size: stats.size };
}
