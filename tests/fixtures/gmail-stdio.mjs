import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mailbox = process.argv[2];
const input = createInterface({ input: process.stdin });
for await (const line of input) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;

  let result;
  if (request.method === "initialize") {
    result = {
      protocolVersion: request.params.protocolVersion,
      serverInfo: { name: "fixture-mailbox", version: "1.0.0" },
      capabilities: { tools: {} },
    };
  } else if (request.method === "tools/call") {
    const { name, arguments: args } = request.params;
    const response = {
      search_emails: "ID: sample\nSubject: Friday calendar",
      read_email:
        "Subject: Friday calendar\n\nCity Desk publishes a Friday calendar.",
      send_email: "Email sent successfully with ID: fixture-delivery",
    };
    if (!Object.hasOwn(response, name))
      throw new Error("Unexpected fixture tool.");
    if (name === "send_email") {
      appendFileSync(mailbox, JSON.stringify(args) + "\n", { mode: 0o600 });
    }
    result = { content: [{ type: "text", text: response[name] }] };
  } else {
    throw new Error("Unexpected fixture request.");
  }

  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n",
  );
}
