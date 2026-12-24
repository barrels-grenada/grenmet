import { OpsApiError } from "@/lib/api";
import { PHOTO_TYPES } from "@/lib/photo-rules";
import { readPhoto } from "@/lib/photos";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** People share computers: a photo never stays in the browser's cache. */
const NO_STORE = { "Cache-Control": "private, no-store" };

const none = (status: number) =>
  new Response(null, { headers: NO_STORE, status });

/** One photo. FastAPI checks that this person may read it. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  const session = await getSession();
  if (!session) return none(401);
  try {
    const photo = await readPhoto(session.accessToken, org, id);
    const type = photo.headers.get("content-type") ?? "";
    if (!(photo.ok && PHOTO_TYPES.includes(type))) return none(502);
    return new Response(photo.body, {
      headers: {
        ...NO_STORE,
        "Content-Security-Policy": "default-src 'none'",
        "Content-Type": type,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return none(error instanceof OpsApiError ? error.status : 502);
  }
}
