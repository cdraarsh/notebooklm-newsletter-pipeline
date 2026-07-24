import { assertLocalRequest, getLogTail } from "@/lib/pipeline";

export async function GET(request: Request) {
  try {
    assertLocalRequest(request);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Rejected." },
      { status: 403 },
    );
  }
  const url = new URL(request.url);
  const requested = Number(url.searchParams.get("lines") || "200");
  const lines = Number.isFinite(requested)
    ? Math.min(Math.max(requested, 1), 500)
    : 200;
  const tail = getLogTail(lines);
  return Response.json({ log: tail });
}
