import { createReadStream } from "node:fs";
import {
  assertLocalRequest,
  parseByteRange,
  resolveMediaFile,
} from "@/lib/pipeline";

function webStream(path: string, range?: { start: number; end: number }) {
  const stream = createReadStream(path, range);
  return new ReadableStream({
    start(controller) {
      stream.on("data", (chunk) => controller.enqueue(chunk));
      stream.on("end", () => controller.close());
      stream.on("error", (error) => controller.error(error));
    },
    cancel() {
      stream.destroy();
    },
  });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  let media;
  try {
    assertLocalRequest(request);
    const { path } = await params;
    media = await resolveMediaFile(path);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Not found";
    const status = /Forbidden|localhost|Proxied/.test(message)
      ? 403
      : message === "Unsupported"
        ? 400
        : 404;
    return new Response(message, { status });
  }

  const range = parseByteRange(request.headers.get("range"), media.size);
  if (range === undefined) {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${media.size}`,
        "Accept-Ranges": "bytes",
      },
    });
  }

  return new Response(webStream(media.actual, range || undefined), {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": media.mimeType,
      "Content-Length": String(
        range ? range.end - range.start + 1 : media.size,
      ),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      ...(range
        ? { "Content-Range": `bytes ${range.start}-${range.end}/${media.size}` }
        : {}),
    },
  });
}
