import {
  assertLocalRequest,
  assertSameOriginMutation,
  getLogFrom,
  getLogSize,
  getPipelineState,
  triggerPipeline,
} from "@/lib/pipeline";

export async function POST(request: Request) {
  try {
    assertSameOriginMutation(request);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Rejected." },
      { status: 403 },
    );
  }
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    return Response.json(
      { error: "Content-Type must be application/json." },
      { status: 415 },
    );
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { error: "Invalid trigger payload." },
      { status: 400 },
    );
  }
  const entries = Object.entries(body);
  if (
    entries.some(
      ([key, value]) =>
        !["today", "force"].includes(key) || typeof value !== "boolean",
    )
  ) {
    return Response.json(
      { error: "Trigger payload contains an invalid key or value." },
      { status: 400 },
    );
  }
  const flags: string[] = [];
  if ((body as { today?: boolean }).today) flags.push("--today");
  if ((body as { force?: boolean }).force) flags.push("--force");

  const result = triggerPipeline(flags);
  if (result.error) {
    return Response.json({ error: result.error }, { status: 409 });
  }
  return Response.json({ pid: result.pid });
}

export async function GET(request: Request) {
  try {
    assertLocalRequest(request);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Rejected." },
      { status: 403 },
    );
  }
  let offset = getLogSize();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const close = () => {
        clearInterval(interval);
        try {
          controller.close();
        } catch {}
      };
      const interval = setInterval(() => {
        const newContent = getLogFrom(offset);
        if (newContent.length > 0) {
          offset += Buffer.byteLength(newContent);
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(newContent)}\n\n`),
          );
        }

        const state = getPipelineState();
        if (state.state !== "running") {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ done: true, state: state.state })}\n\n`,
            ),
          );
          close();
        }
      }, 1000);
      request.signal.addEventListener("abort", close, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
