# Newsletter Dashboard

This dashboard is a local control panel for the newsletter pipeline. It reads and writes only allowlisted repository `.env` settings, triggers local runs, tails `.newsletter/logs/newsletter.log`, and serves generated media from `.newsletter/media/` unless `AUDIO_DIR` overrides it.

## Start

From the repository root:

```bash
npm run newsletter:dashboard
```

That starts Next.js on `127.0.0.1:3000`.

## What It Assumes

- The root `.env` is already configured.
- OAuth was completed manually for NotebookLM, Gmail, and any optional integrations.
- The dashboard is accessed only from the same machine.

## Security Boundary

- Keep it on `127.0.0.1`.
- Do not expose it through LAN binding, tunnels, or public hosting.
- The settings editor only patches allowlisted pipeline keys.
- OAuth tokens are not displayed by the UI.

## Development

```bash
cd web
npm install
npm run dev
```

Build check:

```bash
cd web
npm run build
```
