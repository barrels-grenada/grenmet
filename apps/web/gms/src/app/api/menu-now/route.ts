import { readMenuNow } from "@/lib/menu-now";

export const dynamic = "force-dynamic";

/** The live lines of the phone menu. Public data, the same for every visitor. */
export async function GET() {
  return Response.json(await readMenuNow(new Date()), {
    headers: { "Cache-Control": "public, max-age=120" },
  });
}
