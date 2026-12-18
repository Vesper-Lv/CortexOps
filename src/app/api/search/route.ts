import { NextResponse } from "next/server";
import { runGlobalSearch } from "@/server/services/globalSearch";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") ?? "";
  const includeRawBackups = searchParams.get("includeRawBackups") === "1";

  try {
    const data = await runGlobalSearch(query, { includeRawBackups });
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Search failed", results: [] },
      { status: 500 }
    );
  }
}
