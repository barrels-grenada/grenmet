import { NextResponse } from "next/server";
import { getDeskGate } from "@/lib/desk/gate";

export const dynamic = "force-dynamic";

/** Who is signed in to the desk now, for a page that opens after a link (`PerDesk`). */
export async function GET() {
  const gate = await getDeskGate();
  return NextResponse.json(
    { id: gate.status === "signed-out" ? null : gate.userId },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
