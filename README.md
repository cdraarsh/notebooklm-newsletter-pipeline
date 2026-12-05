# NotebookLM Newsletter Pipeline

Turn a Gmail label into a scheduled newsletter digest you can read in email or review from a local dashboard. The runner handles date selection, overlapping runs and retries, so recurring newsletters can be processed without manually copying each issue into NotebookLM.

**Workflow** — Gmail label → dedicated NotebookLM notebook → summary and optional audio/video → digest email. Drive and YouTube publishing are opt-in.

- **Runner and orchestration** — Node.js selects the newsletter date, coordinates one active run at a time and records successful runs so the scheduler can skip them.
- **Provider integrations** — Gmail MCP supplies search and email tools. The independently maintained [NotebookLM CLI](https://github.com/jacob-bd/notebooklm-mcp-cli) controls NotebookLM. Drive via rclone and YouTube OAuth are optional.
- **Dashboard** — Next.js and TypeScript display status, logs and run history on the same computer.

## Try the runner with simulated input

Use Node.js 24 and install the dependencies from the committed lockfiles:

```bash
git clone https://github.com/cdraarsh/notebooklm-newsletter-pipeline.git
cd notebooklm-newsletter-pipeline
npm ci
npm --prefix web ci
```

This test runs the actual scheduler logic with a simulated provider call. It uses temporary state and requires no Google credentials.

```bash
node --test --test-name-pattern="records success, skips repeats" tests/newsletter-runner.test.mjs
```

Output excerpt:

```text
✔ records success, skips repeats, and lets force rerun the same newsletter date
ℹ tests 1
ℹ pass 1
ℹ fail 0
```

Run `npm run check` to check formatting, lint both applications, run tests with coverage thresholds and build the dashboard. The tests cover date handling, run locks, retry behavior and dashboard request boundaries. Use the controlled test in the [setup guide](docs/newsletter-pipeline-setup.md#7-controlled-core-only-test) to verify your own Google integration.

## Run with your own account

Follow the [setup and authentication guide](docs/newsletter-pipeline-setup.md) to configure Gmail, the NotebookLM CLI, and `.env`. The guide includes instructions for macOS, Linux, WSL2 and Windows.

**Use a dedicated, disposable NotebookLM notebook.** Each real run clears the configured notebook. Set `NOTEBOOK_RESET_CONFIRMED=true` and `NOTEBOOK_RESET_NOTEBOOK_ID` only after verifying its ID.

| Command                        | What it does                                                            |
| ------------------------------ | ----------------------------------------------------------------------- |
| `npm run newsletter:check`     | Checks configuration and authentication without resetting the notebook  |
| `npm run newsletter`           | Processes yesterday's newsletter                                        |
| `npm run newsletter:today`     | Processes today's newsletter                                            |
| `npm run newsletter:scheduled` | Runs within the local schedule window and skips dates already completed |
| `npm run newsletter:dashboard` | Opens the local dashboard at `http://127.0.0.1:3000`                    |

The dashboard binds to loopback and has no login. Keep it on the local computer and avoid exposing it through a LAN address, tunnel, reverse proxy or public deployment.

The pipeline depends on unofficial NotebookLM interfaces and a pinned archived Gmail MCP package. Provider changes can interrupt runs. Recheck authentication after upgrades or account changes.

## License

[MIT](LICENSE).
