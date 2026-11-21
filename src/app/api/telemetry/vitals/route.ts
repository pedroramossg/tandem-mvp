import { NextRequest, NextResponse } from "next/server";
import { vitalsPayloadSchema } from "@/lib/telemetry/vitals-schema";

const MAX_BODY_BYTES = 4096;

export async function POST(req: NextRequest): Promise<NextResponse> {
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Payload too large" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Payload too large" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: "Malformed JSON" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const result = vitalsPayloadSchema.safeParse(parsedJson);
  if (!result.success) {
    return NextResponse.json(
      { error: "Invalid vitals payload" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const { name, value, rating, path } = result.data;
  console.info(
    JSON.stringify({
      type: "web_vital",
      name,
      value: Math.round(value * 100) / 100,
      rating: rating ?? null,
      path,
    })
  );

  return NextResponse.json(
    { ok: true },
    {
      status: 202,
      headers: {
        "Cache-Control": "private, no-store",
      },
    }
  );
}
