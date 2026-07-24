import {
  EDITABLE_ENV_KEYS,
  assertLocalRequest,
  assertSameOriginMutation,
  readEnvFile,
  writeEnvFile,
} from "@/lib/pipeline";

export async function GET(request: Request) {
  try {
    assertLocalRequest(request);
    return Response.json(readEnvFile());
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Rejected." },
      { status: 403 },
    );
  }
}

export async function PUT(request: Request) {
  try {
    assertSameOriginMutation(request);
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
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json(
        { error: "Invalid settings payload." },
        { status: 400 },
      );
    }
    const entries = Object.entries(body);
    const allowed = new Set(EDITABLE_ENV_KEYS);
    if (
      entries.some(
        ([key, value]) => !allowed.has(key) || typeof value !== "string",
      )
    ) {
      return Response.json(
        { error: "Settings contain an invalid key or value." },
        { status: 400 },
      );
    }
    writeEnvFile(Object.fromEntries(entries) as Record<string, string>);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Update failed.";
    const status = /localhost|origin/.test(message) ? 403 : 400;
    return Response.json({ error: message }, { status });
  }
  return Response.json({ ok: true });
}
