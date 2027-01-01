import { isAuthApiError } from "@barrelsgd/auth";
import { ConsolePager } from "@/components/console-pager";
import { DEVICES_PAGE_SIZE, grenadaTime } from "@/lib/push-agents";
import { listUnusedCodes } from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";
import { UnusedCodeRow } from "./unused-code-row";

export async function UnusedCodesSection({
  accessToken,
  canCancel,
  devicePage,
  organisationId,
  page,
}: {
  accessToken: string;
  canCancel: boolean;
  devicePage: number;
  organisationId: string;
  page: number;
}) {
  let list: Awaited<ReturnType<typeof listUnusedCodes>>;
  try {
    list = await listUnusedCodes(accessToken, organisationId, page);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 404) {
      return <p className="text-sm">Device pairing is switched off.</p>;
    }
    reportError(error, "admin-devices");
    return (
      <p className="rounded-md border px-3 py-2 text-sm" role="alert">
        The unused codes could not be loaded. Reload the page to try again.
      </p>
    );
  }
  const now = new Date();
  const lastPage = Math.max(1, Math.ceil(list.count / DEVICES_PAGE_SIZE));
  const linkTo = (target: number) =>
    `/devices?organisation=${encodeURIComponent(organisationId)}&page=${devicePage}&codes_page=${target}#codes-heading`;
  return (
    <>
      {list.data.length > 0 ? (
        <ul className="divide-y rounded-md border">
          {list.data.map((code) => (
            <UnusedCodeRow
              canCancel={canCancel}
              created={grenadaTime(code.created_at, now)}
              expires={grenadaTime(code.expires_at, now)}
              id={code.id}
              key={code.id}
              label={code.label}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm">
          {list.count === 0
            ? "No unused pairing codes."
            : "There are no codes on this page."}
        </p>
      )}
      {lastPage > 1 || page > 1 ? (
        <ConsolePager
          count={list.count}
          label="Pairing code pages"
          lastPage={lastPage}
          nextHref={page < lastPage ? linkTo(page + 1) : undefined}
          page={page}
          previousHref={
            page > 1 ? linkTo(Math.min(page - 1, lastPage)) : undefined
          }
        />
      ) : null}
    </>
  );
}
