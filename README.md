# NotebookLM Newsletter Pipeline

For readers who follow several newsletters in Gmail, this local pipeline turns one label into a scheduled email digest. Check run status and generated media from a local dashboard. The runner handles date selection, overlapping runs and retries, so recurring newsletters can be processed without manually copying each issue into NotebookLM.

**Workflow** — Gmail label → dedicated NotebookLM notebook → summary and optional audio/video → digest email. Drive and YouTube publishing are opt-in.

- **Runner and orchestration** — Node.js selects the newsletter date, coordinates one active run at a time and records successful runs so the scheduler can skip them.
- **Provider integrations** — Gmail MCP supplies search and email tools. The independently maintained [NotebookLM CLI](https://github.com/jacob-bd/notebooklm-mcp-cli) controls NotebookLM. Drive via rclone and YouTube OAuth are optional.
- **Dashboard** — Next.js and TypeScript display status, logs and run history on the same computer.

```mermaid
flowchart LR
    gmail["Gmail label"] --> runner["Scheduled runner"]
    runner --> notebook["NotebookLM"]
    notebook --> digest["Email digest"]
    runner --> state["Run history and media"]
    state --> dashboard["Local dashboard"]
```

## Try a scheduled digest without credentials

Use Node.js 24 and install the dependencies from the committed lockfile:

```bash
git clone https://github.com/cdraarsh/notebooklm-newsletter-pipeline.git
cd notebooklm-newsletter-pipeline
npm ci
node --test --test-name-pattern="builds and delivers a digest" tests/newsletter-pipeline.test.mjs
```

The test exercises the scheduler, source import, summary parsing, digest formatting and success history with a fixture mailbox and a fixed NotebookLM summary. It checks the email against a [captured HTML digest](docs/example-digest.html) made from two fictional newsletters. Open the HTML file locally to see the email layout.

One excerpt from the digest:

> The fictional City Desk newsletter publishes a Friday event calendar.  
> The fictional Studio Notes newsletter outlines a checklist for caption review.

On macOS, Linux or WSL2, run `node --test tests/newsletter-process.test.mjs` to exercise the real runner and worker in separate processes with a fixture Gmail MCP server and NotebookLM CLI. The test verifies one delivery to a fixture mailbox and a skipped second run.

![Local dashboard with a completed fictional newsletter run](docs/dashboard-fixture.png)

The capture shows the production dashboard populated with fictional run history and logs.

Install the dashboard dependencies with `npm --prefix web ci` to run the full checks or start the dashboard. The dashboard shows the date and last run outcome. The digest itself is delivered by email.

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

The pipeline depends on unofficial NotebookLM interfaces and a pinned archived Gmail MCP package. The scheduler retries failures before email submission. It holds uncertain delivery attempts for [manual confirmation](docs/newsletter-pipeline-setup.md#resolve-an-uncertain-delivery) to prevent duplicate digests. Provider changes can interrupt runs. Recheck authentication after upgrades or account changes.

## License

[MIT](LICENSE).
