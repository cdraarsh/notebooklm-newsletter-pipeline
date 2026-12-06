# Newsletter Pipeline Setup and Operations

This is the handoff for the complete local workflow:

`Gmail label → dedicated NotebookLM notebook → summary/audio/video → optional Drive/YouTube → digest email + localhost dashboard`

Follow the stages in order. Do not schedule the pipeline until the acceptance run in Stage 12 passes.

## Quick navigation

- [Install from the lockfiles](#3-install-the-repository)
- [Set up the dedicated NotebookLM notebook](#4-dedicated-notebooklm-notebook-and-nlm-authentication)
- [Authorize Gmail](#5-gmail-label-and-oauth)
- [Verify a core-only run](#7-controlled-core-only-test)
- [Start the local dashboard](#10-local-dashboard)
- [Schedule runs](#11-hourly-scheduler)
- [Resolve an uncertain delivery](#resolve-an-uncertain-delivery)
- [Recover or remove a setup](#13-daily-operations-recovery-and-removal)

## 1. Architecture, accounts, and safety

The pipeline reads messages for one local newsletter date, clears one dedicated NotebookLM notebook, adds those messages as sources, asks NotebookLM for a summary, attempts audio and video generation, and sends the digest through Gmail. Drive audio links and YouTube video uploads are optional; an optional-integration failure is logged but does not prevent the email.

Local output defaults to:

- `.newsletter/logs/newsletter.log` — combined runner and pipeline log
- `.newsletter/history/YYYY-MM-DD.json` — one success/failure stamp per newsletter date
- `.newsletter/newsletter.lock` — exclusive active-run lock
- `.newsletter/media/newsletter-YYYY-MM-DD.{m4a,mp3,mp4}` — generated media

The hourly runner only starts from 10:00 through 21:59 local time and records at most one successful run per newsletter date unless `--force` is used. An empty Gmail search, a failed source import, or a missing summary leaves the date eligible for another attempt. An unconfirmed email submission pauses retries for that date. A failed media download never publishes a previous file as the current run's output. The configured Gmail MCP search returns up to 500 messages, and the runner fails at that ceiling because it cannot page through the results. Use a narrower Gmail label if you reach it. Calendar dates, filenames, logs, and history all use the newsletter date, not UTC.

### Stop-and-read warnings

- The notebook in `NOTEBOOK_URL` is cleared on each real run. Create a dedicated, disposable notebook containing nothing you need to keep.
- `NOTEBOOK_RESET_CONFIRMED=true` and a matching `NOTEBOOK_RESET_NOTEBOOK_ID` are mandatory. Consent is bound to the exact notebook, so changing `NOTEBOOK_URL` forces re-confirmation.
- Newsletter bodies and generated summaries are sent to NotebookLM. Drive and YouTube receive generated media only when enabled.
- Gmail, NotebookLM, Drive, and YouTube have quotas and may throttle long runs. The scheduler retries hourly rather than bypassing provider limits.
- `rclone link` can make a Drive object publicly accessible. Remove the link when it is no longer needed.
- A YouTube video marked `unlisted` is accessible to anyone with its URL. Unlisted is not private.
- The dashboard has no login. It is bound to `127.0.0.1` and must not be exposed through a LAN address, tunnel, reverse proxy, or public deployment.

### Authentication matrix

| Service            | Account used                                                   | Credential                                     | Local storage                                                                                 | Read-only verification                                          | Renewal/account switch                                                            | Revocation                                                                                          |
| ------------------ | -------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| NotebookLM         | Account with access to the dedicated notebook                  | Google browser cookies captured by `nlm`       | Credential directory printed after login; separate persistent browser data on non-WSL systems | `nlm login --check` and `nlm notebook get <ID> --json`          | Reauthenticate with `--force`, switch the named profile, then verify              | Delete CLI credentials and non-WSL browser data; sign out/revoke the Google session                 |
| Gmail              | Account that owns the label and may send to the test recipient | Desktop/Web OAuth client plus refresh token    | `~/.gmail-mcp/gcp-oauth.keys.json` and `~/.gmail-mcp/credentials.json`                        | `npm run newsletter:check` after required settings are complete | Delete credentials and rerun pinned auth for a different account or revoked grant | Delete local files and remove the OAuth grant in Google Account security settings                   |
| Drive (optional)   | Account owning the configured Drive destination                | rclone OAuth refresh token                     | Path printed by `rclone config file`                                                          | `rclone lsd <remote>:` and `rclone about <remote>:`             | `rclone config reconnect <remote>:` or recreate the remote                        | Delete the remote/config entry, unlink public objects, and revoke rclone in Google Account settings |
| YouTube (optional) | Account/channel that will own uploads                          | Desktop OAuth client plus uploader token cache | `YOUTUBE_CLIENT_SECRET_FILE` and `YOUTUBE_WORKING_DIR`                                        | `npm run newsletter:check`, then one small unlisted upload      | Delete the cache and authenticate again when the account/scopes change            | Delete the cache/client file and revoke the app in Google Account settings                          |

Use one Google account throughout unless separation is intentional. For every browser consent screen, check the signed-in email before approving it.

**Stage 1 checkpoint**

- Expected: you can identify the Google account for each enabled service and have created an empty, dedicated NotebookLM notebook.
- State: no credentials or generated files are required yet.
- Pass: losing all contents of the selected notebook would be harmless.
- Fix: create a new notebook and share it with the intended automation account.
- Stop: do not continue with a notebook containing personal or irreplaceable sources.

## 2. Platform prerequisites

Use Node.js 24 for the setup and verification steps, plus Git and a Chrome/Chromium-family browser. The application runtime floor is Node.js 20.9, but the coverage flags in the quality check require Node.js 22.8 or later. Confirm:

```bash
node --version
npm --version
git --version
```

### macOS

Install Node.js and Git using their official installers or a package manager. Install `uv` for `nlm` using the [official uv instructions](https://docs.astral.sh/uv/getting-started/installation/). Apple Silicon uses arm64 binaries; Intel Macs use amd64/x86_64 binaries.

### Linux

Install Node.js, Git, `uv`, and Chrome/Chromium with your distribution's supported packages. A desktop browser is needed for the first login unless you use the documented manual/headless authorization paths.

### Windows: WSL2 recommended

Install WSL2 and a Linux distribution, then install Node.js, Git, and `uv` inside that distribution. Keep the repository in the WSL filesystem for reliable permissions and process handling. Use Windows Chrome through `nlm login --wsl`.

### Native Windows appendix

Native Windows is supported by the Node runner. Install Node.js, Git, Python/`uv`, Chrome, and Windows builds of optional binaries. In `.env`, use `npx.cmd` for `GMAIL_MCP_COMMAND` if `npx` is not resolved by `spawn`, and quote JSON paths normally rather than splitting them into shell strings.

**Stage 2 checkpoint**

- Expected: the version commands succeed in the same terminal/user account that will own the scheduler.
- State: installed tools are on that user's `PATH`.
- Pass: `node --version` reports version 24 and a browser can open local callback URLs.
- Fix: correct `PATH`, restart the terminal, and rerun the commands.
- Stop: do not authenticate from one OS/user and schedule from another.

## 3. Install the repository

Clone the standalone repository, then install both applications:

```bash
git clone https://github.com/cdraarsh/notebooklm-newsletter-pipeline.git
cd notebooklm-newsletter-pipeline
npm ci
npm --prefix web ci
cp .env.example .env
```

PowerShell equivalent for the final command:

```powershell
Copy-Item .env.example .env
```

Run the complete code-quality gate before adding credentials:

```bash
npm run check
```

Do not place OAuth clients in this repository. The supplied `.gitignore` is defensive, but it is not a secret manager.

**Stage 3 checkpoint**

- Expected: formatting, lint, tests, coverage, and the dashboard production build pass; `.env` exists.
- State: repository dependencies live in `node_modules/` and `web/node_modules/`; secrets still live nowhere in the repository.
- Pass: `npm run check` exits successfully.
- Fix: use a supported Node version, remove only the failed install's `node_modules`, reinstall, and rerun the check.
- Stop: do not debug authentication while the local code-quality gate is broken.

## 4. Dedicated NotebookLM notebook and `nlm` authentication

This pipeline uses [`notebooklm-mcp-cli`](https://github.com/jacob-bd/notebooklm-mcp-cli), which supplies the `nlm` command. NotebookLM automation runs through that installed CLI; this repository does not embed a second NotebookLM MCP server.

Install or upgrade the CLI with `uv`:

```bash
uv tool install notebooklm-mcp-cli
# Later upgrades:
uv tool upgrade notebooklm-mcp-cli
nlm --version
```

Create a new NotebookLM notebook named clearly, for example `DISPOSABLE - Newsletter Pipeline`. Copy its full URL into `.env` as `NOTEBOOK_URL`. The Google account authenticated below must be able to open it.

Authenticate interactively:

```bash
# macOS/Linux/native Windows
nlm login

# WSL2
nlm login --wsl

# Separate named account
nlm login --profile newsletter
nlm login switch newsletter
```

`nlm` stores Google cookies in the credential directory printed after login. Built-in authentication on macOS, Linux, and native Windows also keeps a separate persistent browser profile; WSL uses a temporary Windows browser profile and removes it after login. Record credential and browser-profile paths, never their contents. The pipeline uses whichever `nlm` profile is currently active, so always run `nlm login switch <name>` after creating or changing a named profile. On supported Unix systems, keep those directories readable only by your user.

Verify without changing the notebook:

```bash
nlm login --check
nlm login profile list
nlm notebook list
nlm notebook get <NOTEBOOK_ID_FROM_URL> --json
```

Recovery:

- Expired cookies: use `nlm login --profile <name> --force` on macOS/Linux/native Windows, or `nlm login --wsl --profile <name> --force` on WSL. Then run `nlm login switch <name>` and `nlm login --check`.
- Wrong Google account: on macOS/Linux/native Windows, run `nlm login --profile <name> --clear --force`; on WSL, run `nlm login --wsl --profile <name> --force` because its browser profile is temporary. Sign in to the correct account, switch the profile, and rerun `--check`.
- Multiple accounts: use `nlm login switch <name>` or pass the same profile during login, then verify the notebook again.
- Headless host: complete login on an interactive machine/profile using the CLI's documented manual or WSL flow; do not copy cookies through chat, screenshots, or logs.
- Revoke locally: `nlm login profile delete <name>` deletes saved CLI credentials only. After closing the auth browser on non-WSL systems, separately delete the matching CLI-managed browser profile (normally under `~/.notebooklm-mcp-cli/chrome-profiles/<name>/`; legacy default profiles may use `chrome-profile/`). Then remove the matching Google session/grant from the account.

**Stage 4 checkpoint**

- Expected: `login --check` succeeds and `notebook get` returns the exact dedicated notebook.
- State: cookies exist in the credential path printed by `nlm`; non-WSL authentication also has separate browser-profile data. `.env` contains only the notebook URL, not cookies.
- Pass: the returned notebook title and signed-in account are the intended ones.
- Fix: clear/switch the `nlm` profile, authenticate the correct account, and share the notebook with it if needed.
- Stop: do not set the reset acknowledgement until this exact notebook is confirmed disposable.

## 5. Gmail label and OAuth

### Create the input label

In Gmail, create a test label such as `newsletter-pipeline-test`. Create a filter that applies it only to one or two non-sensitive test newsletters. Confirm the label contains a message for the date you will test.

### Create the OAuth client

In [Google Cloud Console](https://console.cloud.google.com/):

1. Create or select a project.
2. Configure the OAuth consent screen. If the app is in testing mode, add the Gmail account as a test user.
3. Enable the Gmail API.
4. Create an OAuth client of type **Desktop app**.
5. Download it, rename it to `gcp-oauth.keys.json`, and move it to `~/.gmail-mcp/` outside the repository.

```bash
mkdir -p ~/.gmail-mcp
chmod 700 ~/.gmail-mcp
# Move the downloaded file using your file manager or an explicit path.
chmod 600 ~/.gmail-mcp/gcp-oauth.keys.json
node scripts/gmail-auth.mjs
chmod 600 ~/.gmail-mcp/credentials.json
```

Native Windows PowerShell equivalent:

```powershell
New-Item -ItemType Directory -Force "$HOME\.gmail-mcp"
icacls "$HOME\.gmail-mcp" /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F"
Move-Item "$HOME\Downloads\YOUR_DOWNLOADED_FILE.json" "$HOME\.gmail-mcp\gcp-oauth.keys.json"
node scripts/gmail-auth.mjs
```

The helper prints a Google consent URL. Open it in a browser on the same machine, check the Google account, and approve read and send access to Gmail. The helper uses a temporary loopback port and verifies both OAuth state and the PKCE challenge. The resulting refresh token is stored at `~/.gmail-mcp/credentials.json` (or `$HOME\.gmail-mcp\credentials.json` on Windows).

Verify that a refresh token was saved without printing its value:

```bash
node -e "const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const p=path.join(os.homedir(),'.gmail-mcp','credentials.json');const c=JSON.parse(fs.readFileSync(p,'utf8'));if(!c.refresh_token)throw new Error('Missing refresh token: revoke the grant and authenticate again');console.log('Gmail refresh token present')"
```

This handoff does not support public or remote/headless Gmail callbacks. Use WSL2 with a local Windows browser or complete setup on an interactive machine; stop if the browser cannot reach the same machine's loopback callback. This repository still pins the archived Gmail MCP package at `1.1.11` for search, read and send. The local helper handles OAuth consent separately with read and send scopes.

Renew/switch/revoke:

1. Revoke the existing app grant under Google Account → Security → Third-party access before switching accounts or removing access.
2. Delete only `~/.gmail-mcp/credentials.json` (or its Windows equivalent).
3. Rerun `node scripts/gmail-auth.mjs`, inspect the signed-in account before consent, run the non-printing refresh-token check above, then run `npm run newsletter:check`.

**Stage 5 checkpoint**

- Expected: auth reports success and `~/.gmail-mcp/credentials.json` exists without its value being printed.
- State: the OAuth client and token are in `~/.gmail-mcp/`, preferably mode 600 on Unix.
- Pass: the authorized account owns the test label and may send mail to the test recipient.
- Fix: confirm the OAuth client is a Desktop app, the consent-screen test user is configured, and Gmail API access is enabled. Then rerun the helper.
- Stop: do not perform a send test until the read-only check in Stage 7 passes.

## 6. Required `.env` configuration

Fill the core settings:

```dotenv
RECIPIENT_EMAIL="your-test-address@example.com"
NOTEBOOK_URL="https://notebooklm.google.com/notebook/YOUR_DEDICATED_NOTEBOOK_ID"
GMAIL_LABELS="newsletter-pipeline-test"
NOTEBOOK_RESET_CONFIRMED="true"
NOTEBOOK_RESET_NOTEBOOK_ID="YOUR_DEDICATED_NOTEBOOK_ID"

NEWSLETTER_STATE_DIR=".newsletter"
AUDIO_DIR=".newsletter/media"
GMAIL_MCP_COMMAND="npx"
GMAIL_MCP_ARGS_JSON='["-y","@gongrzhe/server-gmail-autoauth-mcp@1.1.11"]'
```

On native Windows, use `GMAIL_MCP_COMMAND="npx.cmd"` if required. `GMAIL_MCP_ARGS_JSON` must be a JSON array of strings; this preserves paths and arguments containing spaces. Do not use the older shell-string setting `GMAIL_MCP_ARGS`.

The root `.env` is authoritative for newsletter settings in manual, dashboard-triggered, and scheduled runs. Keep only scheduler mechanics such as `HOME` and `PATH` in the service definition; edit newsletter targets in `.env` or the dashboard, not in inherited process variables.

Keep custom state/media paths either under the ignored `.newsletter/` directory or outside the repository. YouTube's client-secret file and working/token directory must be outside the repository; configuration validation rejects committable repository paths.

Optional modules stay completely blank until their own stages pass:

```dotenv
RCLONE_REMOTE=""
DRIVE_FOLDER=""
YOUTUBE_MCP_COMMAND=""
YOUTUBE_CLIENT_SECRET_FILE=""
YOUTUBE_WORKING_DIR=""
YOUTUBE_CHANNEL_ID=""
```

Copy `NOTEBOOK_RESET_NOTEBOOK_ID` from the final path segment of the verified `NOTEBOOK_URL`; never copy this acknowledgement to another notebook. `RCLONE_REMOTE` is the rclone remote name without a trailing colon. Drive activates only when both Drive fields are valid. YouTube activates only when all four YouTube fields are valid. Partial optional configuration is ignored with a warning.

**Stage 6 checkpoint**

- Expected: all core fields contain deliberate values, the reset ID exactly matches the URL, and optional groups are either complete or empty.
- State: `.env` contains settings and paths only—never OAuth token values or client JSON contents.
- Pass: the recipient is a test inbox, the label is the test label, and reset confirmation refers to the dedicated notebook.
- Fix: compare `.env` with `.env.example`; preserve JSON brackets and quotes around MCP arguments.
- Stop: do not use a production label or mailing list for the first run.

## 7. Controlled core-only test

First verify all configured authentication read-only:

```bash
npm run newsletter:check
```

This checks `nlm login`, reads the configured notebook, and performs a Gmail search against the configured label. If optional integrations are still blank, they are not contacted. The check neither resets the notebook nor sends email, uploads media, or writes a success history stamp.

Then run a controlled date that contains the test message:

```bash
# Process yesterday
npm run newsletter

# Or process today
npm run newsletter:today
```

This second command is destructive to the dedicated notebook and sends one email. Expected evidence:

- The dedicated notebook's old sources/artifacts are cleared and the test message becomes a source.
- The terminal and `.newsletter/logs/newsletter.log` show source ingestion, summary, media attempts, and send completion without token values or newsletter bodies in command logs.
- `.newsletter/history/<newsletter-date>.json` has `"status": "done"`.
- The test recipient receives a plain-text/HTML digest. Any text originating in Gmail/NotebookLM is HTML-escaped before rendering.
- Local media appears under `.newsletter/media/` when NotebookLM generation succeeds.

**Stage 7 checkpoint**

- Expected: the read-only check passes before the controlled real run; the real run produces all evidence above.
- State: logs/history/media are under `.newsletter/`; the Gmail and `nlm` credential locations do not change.
- Pass: the email reaches only the configured test recipient and the history date matches the newsletter date.
- Fix: inspect the last lines of `.newsletter/logs/newsletter.log`, independently recheck the failed service, and use `--force` only after the root cause is fixed.
- Stop: do not enable Drive, YouTube, or a scheduler while core authentication or delivery is failing.

## 8. Optional Google Drive/rclone

Install rclone using the [official OS-specific instructions](https://rclone.org/install/), then create a Google Drive remote:

```bash
rclone config
rclone config file
```

Choose Google Drive and authorize the intended account in the browser. For a headless host, answer `n` to automatic browser configuration, run the displayed `rclone authorize "drive"` command on a browser-equipped machine with the same rclone version, and paste the returned token only into the waiting rclone prompt. Never put that token in `.env`, documentation, screenshots, or logs.

Verify read-only before testing writes:

```bash
rclone lsd <remote>:
rclone about <remote>:
```

Then use a disposable object to test the exact permissions:

```bash
rclone mkdir <remote>:"Newsletter Digests"
rclone touch <remote>:"Newsletter Digests/newsletter-auth-check.txt"
rclone lsf <remote>:"Newsletter Digests"
rclone link <remote>:"Newsletter Digests/newsletter-auth-check.txt"
rclone link --unlink <remote>:"Newsletter Digests/newsletter-auth-check.txt"
rclone deletefile <remote>:"Newsletter Digests/newsletter-auth-check.txt"
```

The URL returned by `rclone link` may be public. Open it only for the verification, run `--unlink`, and confirm anonymous access no longer works.

Enable Drive:

```dotenv
RCLONE_REMOTE="<remote>"
DRIVE_FOLDER="Newsletter Digests"
```

Renew with `rclone config reconnect <remote>:`. To switch accounts, create a new remote name or reconnect after revoking the old grant. To remove it, unlink shared objects, delete the remote in `rclone config`, and revoke rclone in the Google account. The authoritative token-bearing file is always the path printed by `rclone config file`.

**Stage 8 checkpoint**

- Expected: read-only listing/account checks and the upload/link/unlink/delete cycle all succeed.
- State: the refresh token is only in `rclone.conf`; `.env` contains the remote and folder names.
- Pass: the disposable file is deleted and its public link no longer works.
- Fix: `rclone config reconnect <remote>:` with the intended account, then repeat the disposable test.
- Stop: leave both Drive settings blank if public-link behavior or account ownership is uncertain.

## 9. Optional YouTube OAuth and upload

Download the matching v0.2.0 binary from the [`anwerj/youtube-uploader-mcp` release page](https://github.com/anwerj/youtube-uploader-mcp/releases/tag/v0.2.0). This integration is pinned to the OAuth behavior verified in that release:

| Platform                   | Typical release asset                    |
| -------------------------- | ---------------------------------------- |
| macOS Apple Silicon        | `youtube-uploader-mcp-darwin-arm64`      |
| macOS Intel                | the Darwin amd64/x86_64 asset            |
| Linux x86_64 / WSL2 x86_64 | `youtube-uploader-mcp-linux-amd64`       |
| Linux arm64                | the Linux arm64 asset                    |
| Native Windows x86_64      | `youtube-uploader-mcp-windows-amd64.exe` |

On macOS/Linux, mark the downloaded file executable. Keep it at a stable absolute path.

In Google Cloud Console:

1. Enable YouTube Data API v3.
2. Configure the OAuth consent screen and add the intended account as a test user when applicable.
3. Create a **Desktop app** OAuth client.
4. Download `client_secret.json` to a directory outside the repository.

Configure the helper, leaving the channel ID blank at first:

```dotenv
YOUTUBE_MCP_COMMAND="/absolute/path/to/youtube-uploader-mcp-<os>-<arch>"
YOUTUBE_CLIENT_SECRET_FILE="/absolute/path/to/client_secret.json"
YOUTUBE_WORKING_DIR="/absolute/path/to/private/youtube-cache"
YOUTUBE_CHANNEL_ID=""
```

Start authentication, open the returned URL, check the account, approve the requested YouTube scopes, and copy only the returned code:

```bash
npm run newsletter:youtube-auth
npm run newsletter:youtube-auth -- "<RETURNED_CODE>"
```

The helper reads the first redirect URI from your downloaded client JSON and passes that exact value to the uploader's `authenticate` tool. It records that non-secret URI in `YOUTUBE_WORKING_DIR` and refuses the later token exchange if the client file changed, while the pinned uploader reads the same first URI from that file. A Desktop client normally redirects to loopback, where the browser may show a connection error because no callback server is expected—copy only the `code` query parameter from the address bar. The second command performs the uploader's `accesstoken` exchange and calls `channels`. Copy the intended `UC...` channel ID into `YOUTUBE_CHANNEL_ID`. The pipeline never ships a default channel ID.

The uploader requests YouTube upload/read access and may request `youtube.force-ssl` for caption/update features. A personal unverified OAuth app may show an unverified-app warning; proceed only if you created the client and understand the scopes. Scope changes require deleting `.youtube_uploader_channels_cache` from `YOUTUBE_WORKING_DIR` and authenticating again.

Verify with `npm run newsletter:check`, then upload one small disposable MP4 as **unlisted**:

```bash
npm run newsletter:youtube-test-upload -- "/absolute/path/to/small-test.mp4"
```

The helper rejects symlinks, non-MP4 files, empty files, and files over 250 MB. Open the returned video in YouTube Studio, confirm the owner/channel and unlisted status, then delete it after testing.

To switch channels/accounts, delete the local uploader cache, revoke the old grant, authenticate the intended account, rerun `channels`, and update `YOUTUBE_CHANNEL_ID`. Never reuse a cached token while changing only the channel ID.

**Stage 9 checkpoint**

- Expected: channel discovery shows the intended channel and a small unlisted upload appears there.
- State: client JSON remains at `YOUTUBE_CLIENT_SECRET_FILE`; tokens/cache remain under `YOUTUBE_WORKING_DIR`.
- Pass: the returned video belongs to `YOUTUBE_CHANNEL_ID` and is not public.
- Fix: delete the cache, reauthenticate the intended account/scopes, rediscover channels, and retry with a disposable file.
- Stop: leave all four YouTube settings blank if channel ownership is ambiguous. Remember that unlisted is not private.

## 10. Local dashboard

Start it from the repository root:

```bash
npm run newsletter:dashboard
```

Open `http://127.0.0.1:3000`. The server's hard-coded `127.0.0.1` bind is the security boundary; request-header checks are defense in depth, not authentication. The app rejects forwarded/proxied requests and same-origin headers are required for mutations. The settings editor returns and patches only allowlisted newsletter settings, validates core values, preserves comments/unknown `.env` entries, and never returns OAuth tokens or arbitrary process environment values. Media serving accepts only generated newsletter filenames that resolve to regular, non-symlink files inside `AUDIO_DIR` and supports browser range requests.

The dashboard uses this computer’s filesystem and starts a local process. Use the loopback address on the machine where the scheduler runs.

**Stage 10 checkpoint**

- Expected: the page loads only at the loopback URL and shows the same history/log/media state as `.newsletter/`.
- State: no dashboard credential store exists; it reads local `.env` and generated state.
- Pass: settings show only documented keys and a cross-origin API mutation is rejected.
- Fix: stop any port-3000 conflict, restart with `npm run newsletter:dashboard`, and use exactly `127.0.0.1` or `localhost`.
- Stop: never change the host binding to `0.0.0.0` or expose the dashboard through a tunnel.

## 11. Hourly scheduler

All schedulers invoke the same command:

```bash
node /absolute/path/to/repository/scripts/newsletter-runner.mjs --scheduled
```

The runner itself rejects invocations outside 10:00–21:59, holds `.newsletter/newsletter.lock`, removes valid locks only after both the runner and any registered worker have exited, and skips a date that already has a successful history stamp. A live lock is never removed based on age, and `--force` does not bypass it. A failed forced rerun is visible in the logs and preserves any earlier success for that date. When Gmail returns no confirmation, the runner holds further sends for that date until an operator confirms the outcome.

Use absolute paths resolved with `command -v node`, `command -v nlm`, `command -v npx`, and optionally `command -v rclone`. The job must run as the same user who completed every OAuth flow, with that user's `HOME`, `PATH`, repository working directory, and token-store permissions.

### macOS LaunchAgent

Create `~/Library/LaunchAgents/com.local.newsletter-pipeline.plist`, replacing every placeholder with an absolute path:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.local.newsletter-pipeline</string>
  <key>ProgramArguments</key><array>
    <string>/absolute/path/to/node</string>
    <string>/absolute/path/to/repository/scripts/newsletter-runner.mjs</string>
    <string>--check</string>
  </array>
  <key>WorkingDirectory</key><string>/absolute/path/to/repository</string>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>/Users/YOUR_USER</string>
    <key>PATH</key><string>/paths/containing/node:nlm:npx:rclone:/usr/bin:/bin</string>
  </dict>
  <key>StartInterval</key><integer>3600</integer>
</dict></plist>
```

Do not bootstrap it yet. Stage 11 runs this `--check` definition once and unloads it; only Stage 12 activates the restored `--scheduled` definition.

### Linux systemd user timer

Create `~/.config/systemd/user/newsletter-pipeline.service`:

```ini
[Unit]
Description=Local newsletter pipeline

[Service]
Type=oneshot
WorkingDirectory=/absolute/path/to/repository
Environment=HOME=%h
Environment=PATH=/paths/containing/node:nlm:npx:rclone:/usr/local/bin:/usr/bin:/bin
ExecStart=/absolute/path/to/node /absolute/path/to/repository/scripts/newsletter-runner.mjs --check
```

Create `~/.config/systemd/user/newsletter-pipeline.timer`:

```ini
[Unit]
Description=Retry newsletter pipeline hourly

[Timer]
OnCalendar=hourly
Persistent=true
Unit=newsletter-pipeline.service

[Install]
WantedBy=timers.target
```

Create both files, but do not enable the timer. Stage 11 starts the `--check` service once; only Stage 12 enables the timer after acceptance.

```bash
systemctl --user daemon-reload
```

### Windows Task Scheduler invoking WSL2

Create a task owned by the same Windows/WSL user. Trigger it hourly. Use:

- Program: `C:\Windows\System32\wsl.exe`
- Arguments: `-d <Distro> --user <LinuxUser> --cd /absolute/wsl/repository /absolute/path/to/node scripts/newsletter-runner.mjs --check`
- Start in: leave blank; `--cd` sets it.
- Security: run only as the intended user; do not select a service account with a different WSL home.

Leave the hourly trigger disabled until Stage 12.

### Native Windows Task Scheduler

Create an hourly task under the same Windows account that authenticated. Use:

- Program: `C:\Program Files\nodejs\node.exe`
- Arguments: `"C:\absolute\repository\scripts\newsletter-runner.mjs" --check`
- Start in: `C:\absolute\repository`

Ensure the task's user `PATH` includes `nlm.exe`, `npx.cmd`, and optional binaries. Do not embed token values in the task definition. Leave the hourly trigger disabled until Stage 12.

### Scheduler credential test

Before enabling recurring execution, run the already-configured `--check` through the scheduler's exact service/task context.

- macOS: run `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.local.newsletter-pipeline.plist`, then `launchctl kickstart -k gui/$(id -u)/com.local.newsletter-pipeline`. Inspect `.newsletter/logs/newsletter.log`, run `launchctl bootout gui/$(id -u)/com.local.newsletter-pipeline`, replace `--check` with `--scheduled`, and leave the agent unloaded.
- Linux: run `systemctl --user daemon-reload`, `systemctl --user start newsletter-pipeline.service`, and `journalctl --user -u newsletter-pipeline.service -n 100 --no-pager`. Replace `--check` with `--scheduled`, run `systemctl --user daemon-reload`, and leave the timer disabled.
- WSL2 Task Scheduler: with the hourly trigger disabled, run the task manually, inspect the WSL repository log, then replace the final `--check` argument with `--scheduled` without enabling the trigger.
- Native Windows Task Scheduler: with the hourly trigger disabled, choose **Run**, inspect the repository log, then replace `--check` with `--scheduled` without enabling the trigger.

A common failure is that interactive auth works while the background job has a different `HOME` or `PATH` and cannot see `~/.gmail-mcp`, the active `nlm` profile, `rclone.conf`, or YouTube cache.

**Stage 11 checkpoint**

- Expected: the scheduler context passes one manual `--check`, its log entry appears in `.newsletter/logs/newsletter.log`, and no recurring job is active.
- State: credentials remain in the original user's home; the scheduler stores no copied secrets.
- Pass: user, `HOME`, `PATH`, working directory, date/time zone, and credential paths match the manual run.
- Fix: correct the service/task context and rerun `--check`; never copy tokens into the repository to work around it.
- Stop: keep recurring execution disabled until both this check and Stage 12 pass.

### Resolve an uncertain delivery

The runner writes a local delivery record before submitting an email. If Gmail accepts the message but the confirmation is lost, that record stops scheduled and forced sends for the same date.

1. In Gmail Sent, look up the dated subject `Newsletter Digest - YYYY-MM-DD` and confirm the intended recipients.
2. If Gmail sent it, run `npm run newsletter -- --confirm-sent`. If you verified it was never sent, run `npm run newsletter -- --confirm-unsent`.
3. These commands target yesterday by default. Add `--today` for today’s digest. Confirmation itself never sends mail. After confirming an unsent digest, run the normal command again or wait for the scheduler.

If the uncertain record is older than yesterday, check it against Gmail Sent for that date. The CLI only reconciles today and yesterday. Historical records remain local for reference, and the recurring scheduler has already moved to a newer date.

## 12. End-to-end acceptance

Use a test label, test recipient, dedicated notebook, disposable Drive folder, and disposable unlisted YouTube upload.

1. `nlm login --check` succeeds and read-only notebook access returns the dedicated notebook.
2. `npm run newsletter:check` succeeds for Gmail and every configured optional integration.
3. `npm run newsletter:today` resets only the dedicated notebook, ingests test mail, and sends one digest.
4. The digest's date matches `.newsletter/history/YYYY-MM-DD.json` and local media names.
5. If Drive is enabled, the audio object exists and its sharing behavior is intentional.
6. If YouTube is enabled, the returned video belongs to the configured channel and is unlisted.
7. A second normal invocation for the same date reports `already-done`; a deliberate force run is available with `node scripts/newsletter-runner.mjs --today --force`.
8. The scheduler-context `--check` succeeds.
9. The dashboard shows status, logs, history, and playable existing media at `127.0.0.1`.

Only after all nine checks pass, activate recurring execution:

- macOS: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.local.newsletter-pipeline.plist`, then confirm it with `launchctl print gui/$(id -u)/com.local.newsletter-pipeline`.
- Linux: `systemctl --user enable --now newsletter-pipeline.timer`, then confirm it with `systemctl --user list-timers newsletter-pipeline.timer`.
- WSL2 or native Windows: enable the task's hourly trigger, then confirm its next-run time and user in Task Scheduler. Do not manually run the restored `--scheduled` command merely to test activation.

**Stage 12 checkpoint**

- Expected: evidence exists at every boundary, no unintended recipient, notebook, Drive item, or channel was touched, and the recurring scheduler is now active.
- State: the installation is ready for the production label/recipient only after you deliberately update them.
- Pass: all nine checks succeed in order.
- Fix: disable the scheduler, fix the first failing boundary, and rerun from its read-only verification.
- Stop: one failed boundary fails the acceptance run; later successes do not override it.

## 13. Daily operations, recovery, and removal

### Commands

- `npm run newsletter` — process yesterday
- `npm run newsletter:today` — process today
- `npm run newsletter:scheduled` — locked/idempotent scheduled attempt
- `npm run newsletter:check` — read-only authentication/configuration verification
- `node scripts/newsletter-runner.mjs --force` — deliberately rerun yesterday
- `npm run newsletter:youtube-auth -- [code]` — start/complete YouTube OAuth
- `npm run newsletter:youtube-test-upload -- <small.mp4>` — upload a disposable unlisted OAuth test
- `npm run newsletter:dashboard` — start the localhost dashboard

### Recovery rules

- Failed runs receive a failure history stamp and may be retried normally after repair. Successful dates require `--force` for a rerun.
- An active lock is never bypassed. Confirm the recorded PID is dead or wait; stale/dead locks are removed automatically.
- An unreadable lock, a reused PID, or an interrupted lock change may require manual recovery. Stop the scheduler and dashboard, then verify that neither the newsletter runner nor its pipeline worker is active. Remove the affected `newsletter.lock` or `newsletter.lock.acquiring` file from the configured state directory before restarting.
- Back up `.env` only through an encrypted local backup. Generated `.newsletter/` state can be recreated and should not be treated as a credential backup.
- Do not back up or transfer OAuth tokens through Git. Reauthenticate on a replacement machine.
- For account switching, revoke/delete the old service's local cache first, authenticate the new account, repeat read-only checks, then repeat a disposable write test.

### Remove this installation

1. Disable/unload the timer or scheduled task and stop the dashboard.
2. Remove `.newsletter/` and any custom `NEWSLETTER_STATE_DIR`/`AUDIO_DIR` media.
3. Run `nlm login profile delete <name>` to delete saved credentials. On non-WSL systems, close the auth browser and separately delete the matching CLI-managed browser profile; WSL removes its temporary Windows profile after login.
4. Delete `~/.gmail-mcp/credentials.json` and, if the client is no longer needed, `gcp-oauth.keys.json`.
5. Run `rclone link --unlink` for every public object, remove the remote, and delete unneeded `rclone.conf` entries.
6. Delete the YouTube cache/working directory and client secret; delete or privatize test uploads.
7. Revoke NotebookLM/Gmail/rclone/YouTube grants and sessions in each Google account's Security settings.
8. Remove the repository only after confirming no credential path was stored inside it.

Final pass condition: the scheduler/dashboard are stopped, local credential caches are gone, Google grants are revoked, public Drive links no longer resolve, and disposable YouTube uploads/media/state are removed.
