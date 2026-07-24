import { assertLocalRequest, getPipelineState } from "@/lib/pipeline";

export async function GET(request: Request) {
  try {
    assertLocalRequest(request);
    return Response.json(getPipelineState());
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Rejected." },
      { status: 403 },
    );
  }
}
