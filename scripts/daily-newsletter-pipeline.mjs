#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  ROOT_DIR,
  MAX_NEWSLETTERS_PER_DAY,
  assertCompleteNewsletterSet,
  assertRequiredPipelineConfig,
  dateRange,
  ensureDir,
  escapeHtml,
  gmailLabelQuery,
  mediaBaseName,
  parsePipelineConfig,
  redactCommandArgs,
  renderMarkdownToSafeHtml,
  getNewsletterDateInfo,
  writeDeliveryState,
} from "./newsletter-common.mjs";

function parseArgs(argv) {
  const options = { today: false, check: false, date: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--today") options.today = true;
    else if (argument === "--check") options.check = true;
    else if (argument === "--date") {
      options.date = argv[index + 1] || "";
      dateRange(options.date);
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function logMessage(message, ...rest) {
  console.log(message, ...rest);
}

function nlm(args, timeoutMs = 120_000) {
  const printable = redactCommandArgs(args)
    .map((argument) => JSON.stringify(argument))
    .join(" ");
  logMessage(`[nlm] ${printable}`);
  try {
    return execFileSync("nlm", args, {
      cwd: ROOT_DIR,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`nlm ${args.slice(0, 2).join(" ")} failed.`);
  }
}

function runRclone(args, timeoutMs = 300_000) {
  try {
    return execFileSync("rclone", args, {
      cwd: ROOT_DIR,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`rclone ${args[0] || "command"} failed.`);
  }
}

function htmlToText(str) {
  if (!/<!DOCTYPE|<html|<body|<div|<table/i.test(str)) return str;
  return str
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ( $1 )")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractArticleUrl(text) {
  return (
    text.match(/https:\/\/www\.[^\s"<>)]*(?:\/p\/|\/cp\/)\d+/)?.[0] || null
  );
}

function isHollowBody(text) {
  return (
    text
      .replace(/https?:\/\/\S+/g, "")
      .replace(
        /^(Unsubscribe|View this|Read online|You're receiving|Manage preferences).*$/gim,
        "",
      )
      .replace(/\s+/g, " ")
      .trim().length < 200
  );
}

function parseSearchResults(raw) {
  const text = raw?._raw || raw?.text || "";
  return text
    .split(/^ID: /m)
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      return {
        id: lines[0]?.trim(),
        subject:
          lines
            .find((line) => line.startsWith("Subject:"))
            ?.replace("Subject: ", "") || "",
      };
    })
    .filter((entry) => entry.id);
}

function parseEmailBody(raw) {
  const text = raw?._raw || raw?.text || "";
  const bodyStart = text.indexOf("\n\n");
  return {
    subject: text.match(/^Subject: (.+)$/m)?.[1] || "Newsletter",
    body: bodyStart > -1 ? text.slice(bodyStart + 2) : "",
  };
}

function buildHtmlEmail(
  newsletterDate,
  summaryHtml,
  audioLink,
  videoLink,
  sourceCount,
) {
  const buttons = [
    audioLink
      ? `<a href="${escapeHtml(audioLink)}" style="display:inline-block;padding:12px 24px;background:#0f766e;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;margin-right:12px;">Listen</a>`
      : "",
    videoLink
      ? `<a href="${escapeHtml(videoLink)}" style="display:inline-block;padding:12px 24px;background:#1d4ed8;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Watch</a>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0;background:#f4f4f5;"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="padding:28px 36px;background:linear-gradient(135deg,#134e4a,#155e75);color:#ffffff;">
<h1 style="margin:0;font-size:24px;">Daily Newsletter Digest</h1>
<p style="margin:8px 0 0;color:#ccfbf1;">${escapeHtml(newsletterDate)} · ${sourceCount} source(s)</p>
</td></tr>
${buttons ? `<tr><td style="padding:20px 36px 0;text-align:center;">${buttons}</td></tr>` : ""}
<tr><td style="padding:24px 36px;color:#18181b;font-size:15px;line-height:1.7;">
${summaryHtml
  .replace(
    /<h3>(.*?)<\/h3>/g,
    `<div style="margin:24px 0 12px;padding:12px 16px;background:#f0fdfa;border-left:4px solid #0f766e;border-radius:0 8px 8px 0;"><h3 style="margin:0;color:#134e4a;font-size:16px;">$1</h3></div>`,
  )
  .replace(
    /<h2>(.*?)<\/h2>/g,
    `<div style="margin:28px 0 14px;padding:14px 18px;background:#eff6ff;border-left:4px solid #2563eb;border-radius:0 8px 8px 0;"><h2 style="margin:0;color:#1e3a8a;font-size:18px;">$1</h2></div>`,
  )
  .replace(/<ul>/g, `<ul style="padding-left:20px;margin:8px 0;">`)
  .replace(/<li>/g, `<li style="margin:6px 0;color:#3f3f46;">`)
  .replace(/<strong>/g, `<strong style="color:#09090b;">`)
  .replace(/<sup>/g, `<sup style="color:#71717a;font-size:11px;">`)
  .replace(
    /<hr>/g,
    `<hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0;">`,
  )}
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function deleteNotebookSources(notebookId, nlm) {
  const existingIds = nlm(["source", "list", notebookId, "--quiet"])
    .split("\n")
    .filter(Boolean);
  if (!existingIds.length) return;
  logMessage(`[pipeline] Deleting ${existingIds.length} old source(s)...`);
  for (let index = 0; index < existingIds.length; index += 10) {
    nlm([
      "source",
      "delete",
      ...existingIds.slice(index, index + 10),
      "--confirm",
    ]);
  }
}

function deleteAllArtifacts(notebookId, nlm) {
  const artifacts = JSON.parse(nlm(["studio", "status", notebookId, "--json"]));
  if (!Array.isArray(artifacts) || artifacts.length === 0) return;
  logMessage(`[pipeline] Deleting ${artifacts.length} old artifact(s)...`);
  for (const artifact of artifacts) {
    nlm([
      "studio",
      "delete",
      notebookId,
      artifact.artifact_id || artifact.id,
      "--confirm",
    ]);
  }
}

async function waitForArtifact(notebookId, artifactId, nlm, wait) {
  const timeoutMs = 1_800_000;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const payload = JSON.parse(
      nlm([
        "studio",
        "status",
        notebookId,
        "--artifact-id",
        artifactId,
        "--json",
      ]),
    );
    const status = Array.isArray(payload)
      ? payload[0]?.status
      : payload?.status;
    if (status === "completed") return;
    logMessage(
      `[pipeline] Waiting for artifact ${artifactId}... (${status || "pending"})`,
    );
    await wait(15_000);
  }
  throw new Error(
    `Artifact ${artifactId} did not complete within ${timeoutMs / 1000}s.`,
  );
}

async function connectMcp(command, args) {
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/stdio.js"),
  ]);
  const transport = new StdioClientTransport({
    command,
    args,
    cwd: ROOT_DIR,
    stderr: "ignore",
  });
  const client = new Client({ name: "newsletter-pipeline", version: "2.0.0" });
  await client.connect(transport);
  return client;
}

async function callTool(client, name, args, timeoutMs = 120_000) {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout: timeoutMs,
    resetTimeoutOnProgress: true,
  });
  if (result.isError) throw new Error(`${name} failed.`);
  const text = result.content?.[0]?.text;
  if (typeof text !== "string") {
    if (["search_emails", "read_email", "send_email"].includes(name)) {
      throw new Error(`${name} returned no Gmail response.`);
    }
    return result.content;
  }
  if (/^\s*Error:/i.test(text)) throw new Error(`${name} failed.`);
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text };
  }
}

function uploadToDrive(config, localPath, remoteName, runRclone) {
  const destination = `${config.driveRemote}:${config.driveFolder}/${remoteName}`;
  logMessage(`[drive] Uploading ${remoteName}...`);
  runRclone(["copyto", localPath, destination]);
  const link = runRclone(["link", destination], 30_000);
  logMessage(`[drive] Link created.`);
  return link;
}

async function generateMedia(kind, config, newsletterDate, nlm, wait) {
  const extension = kind === "audio" ? ".m4a" : ".mp4";
  const name = mediaBaseName(newsletterDate, extension);
  logMessage(`[pipeline] Generating ${kind}...`);

  try {
    const artifact = JSON.parse(
      nlm([kind, "create", config.notebookId, "--confirm", "--json"], 600_000),
    );
    const artifactId = artifact.artifact_id || artifact.id;
    if (!artifactId) {
      throw new Error(`NotebookLM returned no ${kind} artifact ID.`);
    }
    await waitForArtifact(config.notebookId, artifactId, nlm, wait);
    const stagingDir = mkdtempSync(resolve(config.audioDir, ".download-"));
    try {
      const stagingPath = resolve(stagingDir, name);
      nlm(
        [
          "download",
          kind,
          config.notebookId,
          "--id",
          artifactId,
          "-o",
          stagingPath,
        ],
        600_000,
      );
      const file = lstatSync(stagingPath);
      if (!file.isFile() || file.size === 0) {
        throw new Error("NotebookLM did not download a nonempty media file.");
      }
      const finalPath = resolve(config.audioDir, name);
      renameSync(stagingPath, finalPath);
      return finalPath;
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error(`[pipeline] ${kind} failed:`, error.message);
    return null;
  }
}

async function checkAuthentication(
  dateInfo,
  config,
  nlm,
  connectMcp,
  runRclone,
) {
  logMessage("[check] Verifying NotebookLM authentication...");
  nlm(["login", "--check"]);
  nlm(["notebook", "get", config.notebookId, "--json"]);

  logMessage("[check] Verifying Gmail with a read-only label search...");
  const gmail = await connectMcp(config.gmailCommand, config.gmailArgs);
  try {
    await callTool(gmail, "search_emails", {
      query: `${gmailLabelQuery(config.gmailLabel)} after:${dateInfo.queryAfter} before:${dateInfo.queryBefore}`,
      maxResults: 1,
    });
  } finally {
    await gmail.close().catch(() => {});
  }

  if (config.driveEnabled) {
    logMessage("[check] Verifying optional Drive remote read-only...");
    runRclone(["lsd", `${config.driveRemote}:`], 30_000);
  }

  if (config.youtubeEnabled) {
    logMessage(
      "[check] Verifying optional YouTube channel access read-only...",
    );
    const youtube = await connectMcp(config.youtubeCommand, config.youtubeArgs);
    try {
      await callTool(youtube, "channels", {});
    } finally {
      await youtube.close().catch(() => {});
    }
  }

  logMessage("[check] All configured authentication checks passed.");
}

export async function runPipeline(
  config,
  options,
  {
    notebook = nlm,
    openClient = connectMcp,
    driveCommand = runRclone,
    wait = delay,
  } = {},
) {
  assertRequiredPipelineConfig(config);
  const dateInfo = getNewsletterDateInfo({
    today: options.today,
    date: options.date || undefined,
  });
  const newsletterDate = dateInfo.newsletterDate;

  for (const warning of config.warnings) console.error(`[config] ${warning}`);
  if (options.check) {
    await checkAuthentication(
      dateInfo,
      config,
      notebook,
      openClient,
      driveCommand,
    );
    return;
  }

  logMessage(`[pipeline] Fetching newsletters for ${newsletterDate}`);

  ensureDir(config.logsDir);
  ensureDir(config.historyDir);
  ensureDir(config.audioDir);

  let gmail;
  try {
    gmail = await openClient(config.gmailCommand, config.gmailArgs);

    const searchResult = await callTool(gmail, "search_emails", {
      query: `${gmailLabelQuery(config.gmailLabel)} after:${dateInfo.queryAfter} before:${dateInfo.queryBefore}`,
      maxResults: MAX_NEWSLETTERS_PER_DAY,
    });

    const emails = parseSearchResults(searchResult);
    assertCompleteNewsletterSet(emails.length, newsletterDate);

    logMessage(`[pipeline] Found ${emails.length} newsletter(s)`);

    const bodies = [];
    for (const email of emails) {
      const detail = await callTool(gmail, "read_email", {
        messageId: email.id,
      });
      const parsed = parseEmailBody(detail);
      bodies.push({
        subject: parsed.subject || email.subject || "Newsletter",
        body: htmlToText(parsed.body),
        rawBody: parsed.body,
      });
    }

    if (bodies.some(({ body }) => !body.trim())) {
      throw new Error(
        "Gmail returned an empty newsletter body. No digest was sent.",
      );
    }
    deleteNotebookSources(config.notebookId, notebook);

    for (const [index, { subject, body, rawBody }] of bodies.entries()) {
      const articleUrl = isHollowBody(body) ? extractArticleUrl(rawBody) : null;
      logMessage(
        `[pipeline] Adding source ${index + 1}/${bodies.length}${articleUrl ? " (url)" : ""}`,
      );
      const source =
        articleUrl === null
          ? ["--text", body, "--title", subject]
          : ["--url", articleUrl];
      notebook(
        ["source", "add", config.notebookId, ...source, "--wait"],
        700_000,
      );
    }

    let summary = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const raw = notebook(
          [
            "notebook",
            "query",
            config.notebookId,
            "Summarize all of the key points from every newsletter source added for this digest date. Nothing should be missed. Group by topic.",
            "--json",
          ],
          300_000,
        );
        const parsed = JSON.parse(raw);
        summary = [parsed?.answer, parsed?.response]
          .find((value) => typeof value === "string" && value.trim())
          ?.trim();
        if (!summary) throw new Error("NotebookLM returned no usable summary.");
        break;
      } catch (error) {
        console.error(
          `[pipeline] Query attempt ${attempt}/3 failed:`,
          error.message,
        );
        if (attempt < 3) {
          logMessage("[pipeline] Waiting 30s for indexing...");
          await wait(30_000);
        }
      }
    }

    if (!summary) {
      throw new Error(
        "NotebookLM summary failed after three attempts. No digest was sent.",
      );
    }

    try {
      deleteAllArtifacts(config.notebookId, notebook);
    } catch (error) {
      console.error("[pipeline] Artifact cleanup failed:", error.message);
    }
    const audioPath = await generateMedia(
      "audio",
      config,
      newsletterDate,
      notebook,
      wait,
    );
    const videoPath = await generateMedia(
      "video",
      config,
      newsletterDate,
      notebook,
      wait,
    );

    let audioLink = null;
    if (audioPath && config.driveEnabled) {
      try {
        audioLink = uploadToDrive(
          config,
          audioPath,
          mediaBaseName(newsletterDate, ".m4a"),
          driveCommand,
        );
      } catch (error) {
        console.error("[pipeline] Drive upload failed:", error.message);
      }
    }

    let videoLink = null;
    if (videoPath && config.youtubeEnabled) {
      let youtube;
      try {
        youtube = await openClient(config.youtubeCommand, config.youtubeArgs);
        const uploadResult = await callTool(
          youtube,
          "upload_video",
          {
            file_path: videoPath,
            title: `Newsletter Digest - ${newsletterDate}`,
            description: `Daily newsletter digest for ${newsletterDate}.`,
            tags: "newsletter,digest,daily",
            category_id: "22",
            channel_id: config.youtubeChannelId,
            status: "unlisted",
          },
          600_000,
        );
        const videoId = uploadResult?.video_id || uploadResult?.id;
        if (videoId) {
          videoLink = `https://youtube.com/watch?v=${videoId}`;
          logMessage("[youtube] Upload complete.");
        }
      } catch (error) {
        console.error("[pipeline] YouTube upload failed:", error.message);
      } finally {
        await youtube?.close().catch(() => {});
      }
    }

    const summaryHtml = renderMarkdownToSafeHtml(summary);
    const htmlBody = buildHtmlEmail(
      newsletterDate,
      summaryHtml,
      audioLink,
      videoLink,
      bodies.length,
    );
    const plainBody = [
      `Daily Newsletter Digest - ${newsletterDate}`,
      "=".repeat(36),
      "",
      summary,
      "",
      "---",
      `Sources processed: ${bodies.length}`,
      audioLink
        ? `Audio: ${audioLink}`
        : "Audio: not configured or generation failed",
      videoLink
        ? `Video: ${videoLink}`
        : "Video: not configured or generation failed",
    ].join("\n");

    writeDeliveryState(config.historyDir, newsletterDate, "sending");
    const receipt = await callTool(gmail, "send_email", {
      to: config.recipients,
      subject: `Newsletter Digest - ${newsletterDate}`,
      body: plainBody,
      htmlBody,
      mimeType: "multipart/alternative",
    });

    const providerConfirmed = /^Email sent successfully with ID:\s*\S+/i.test(
      receipt?._raw || "",
    );
    const customConfirmed =
      receipt?.sent === true ||
      (typeof receipt?.id === "string" && receipt.id.trim().length > 0);
    if (!providerConfirmed && !customConfirmed) {
      throw new Error(
        "Gmail did not confirm delivery. Check Sent before a manual retry.",
      );
    }
    writeDeliveryState(config.historyDir, newsletterDate, "confirmed");
    logMessage("[pipeline] Done.");
  } finally {
    await gmail?.close().catch(() => {});
  }
}

async function main() {
  if (!process.connected) {
    throw new Error(
      "Start the newsletter pipeline through the newsletter runner.",
    );
  }
  // The runner registers this process in its lock before allowing provider work.
  await new Promise((accept, reject) => {
    const orphaned = () =>
      reject(new Error("The newsletter runner stopped before startup."));
    process.once("disconnect", orphaned);
    process.once("message", (message) => {
      process.off("disconnect", orphaned);
      if (message === "start") accept();
      else
        reject(
          new Error("The newsletter worker did not receive a start signal."),
        );
    });
  });
  await runPipeline(
    parsePipelineConfig(process.env),
    parseArgs(process.argv.slice(2)),
  );
}

if (
  process.argv[1] &&
  realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)
) {
  main()
    .catch((error) => {
      console.error("[pipeline] FATAL:", error);
      process.exitCode = 1;
    })
    .finally(() => {
      if (process.connected) process.disconnect();
    });
}
