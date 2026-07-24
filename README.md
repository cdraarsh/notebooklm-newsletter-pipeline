# NotebookLM Newsletter Pipeline

A local, cross-platform workflow that turns a Gmail label into a NotebookLM digest:

`Gmail label → dedicated NotebookLM notebook → summary/audio/video → optional Drive/YouTube → digest email + localhost dashboard`

NotebookLM automation is provided by the independently maintained [`notebooklm-mcp-cli`](https://github.com/jacob-bd/notebooklm-mcp-cli) package and its `nlm` command. This repository contains the orchestration, scheduler, dashboard, tests, and setup guide.

## Important safety warning

Every real run clears the configured NotebookLM notebook. Use a dedicated, disposable notebook and set both `NOTEBOOK_RESET_CONFIRMED=true` and `NOTEBOOK_RESET_NOTEBOOK_ID` only after verifying its ID.

The dashboard has no login. It binds to `127.0.0.1` and must never be exposed through a LAN address, tunnel, reverse proxy, or public deployment.

## Start here

Follow the complete [setup and authentication guide](./docs/newsletter-pipeline-setup.md). It covers macOS, Linux, WSL2, native Windows, every OAuth flow, controlled acceptance testing, schedulers, renewal, account switching, revocation, and removal.

```bash
git clone https://github.com/cdraarsh/notebooklm-newsletter-pipeline.git
cd notebooklm-newsletter-pipeline
npm install
npm --prefix web install
cp .env.example .env
npm run check
```

Install the NotebookLM CLI separately:

```bash
uv tool install notebooklm-mcp-cli
nlm login
nlm login --check
```

## Commands

- `npm run newsletter` — process yesterday
- `npm run newsletter:today` — process today
- `npm run newsletter:scheduled` — locked/idempotent scheduled execution
- `npm run newsletter:check` — read-only configuration and authentication check
- `npm run newsletter:youtube-auth -- [code]` — optional YouTube OAuth
- `npm run newsletter:youtube-test-upload -- <small.mp4>` — optional unlisted test upload
- `npm run newsletter:dashboard` — local dashboard at `127.0.0.1:3000`
- `npm run check` — formatting, lint, tests, coverage, and dashboard production build

Drive and YouTube are optional. The core Gmail → NotebookLM → digest email flow works without them.

## Status

This automation relies on unofficial NotebookLM interfaces and a pinned archived Gmail MCP package. Provider changes can break it without notice; run `npm run newsletter:check` after upgrades or authentication changes.

## License

MIT
