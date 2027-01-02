import { getPayload } from "payload";
import { findGaaNews } from "../../../../lib/gaa-feed";
import { gaaNewsOpen } from "../../../../lib/gaa-switch";
import { NO_STORE } from "../../../../lib/public-feed";
import { reportError } from "../../../../lib/report-error";
import config from "../../../../payload.config";

export const dynamic = "force-dynamic";
const PAGE = /^[1-9]\d{0,4}$/u;
export async function GET(request: Request) {
  if (!(await gaaNewsOpen()))
    return new Response(null, { status: 404, headers: NO_STORE });
  const page = new URL(request.url).searchParams.get("page") ?? "1";
  if (!PAGE.test(page))
    return Response.json(
      { error: "Ask for a page from 1" },
      { status: 400, headers: NO_STORE }
    );
  try {
    const list = await findGaaNews(await getPayload({ config }), Number(page));
    return Response.json(list, { headers: NO_STORE });
  } catch (error) {
    reportError(error, "cms-public-gaa-news");
    return Response.json(
      { error: "Content is unavailable" },
      { status: 503, headers: NO_STORE }
    );
  }
}
