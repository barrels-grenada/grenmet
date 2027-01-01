import { getPayload } from "payload";
import { NO_STORE } from "../../../../lib/public-feed";
import { reportError } from "../../../../lib/report-error";
import { findSignal, isSignalKind } from "../../../../lib/signal-feed";
import config from "../../../../payload.config";

export const dynamic = "force-dynamic";

const PAGE = /^[1-9]\d{0,4}$/u;

/**
 * Anonymous, published-only Grenada Signal items: `kind` is stories or briefs,
 * a page at a time (`page`, from 1). `nextPage` is null on the last one.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const kind = searchParams.get("kind");
  const page = searchParams.get("page") ?? "1";
  if (!(isSignalKind(kind) && PAGE.test(page)))
    return Response.json(
      { error: "Ask for kind=stories or kind=briefs, and a page from 1" },
      { status: 400, headers: NO_STORE }
    );
  try {
    const payload = await getPayload({ config });
    const list = await findSignal(payload, kind, { page: Number(page) });
    return Response.json(list, { headers: NO_STORE });
  } catch (error) {
    reportError(error, "cms-public-signal");
    return Response.json(
      { error: "Content is unavailable" },
      { status: 503, headers: NO_STORE }
    );
  }
}
