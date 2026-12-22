import { CancelCode } from "@/components/devices/cancel-code";
import { codeRowId, grenadaTime } from "@/lib/push-agents";
import { listUnusedCodes } from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";

/** The codes that would still pair a device. A failed read never shows as none. */
export async function UnusedCodesSection({
  accessToken,
  organisationId,
}: {
  accessToken: string;
  organisationId: string;
}) {
  let list: Awaited<ReturnType<typeof listUnusedCodes>>;
  try {
    list = await listUnusedCodes(accessToken, organisationId);
  } catch (error) {
    reportError(error, "admin-devices");
    return (
      <p className="rounded-md border px-3 py-2 text-sm" role="alert">
        Problem: the unused codes could not be loaded. Reload the page to try
        again.
      </p>
    );
  }
  if (list.data.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">No unused pairing codes.</p>
    );
  }
  const now = new Date();
  const hidden = list.count - list.data.length;
  return (
    <div className="space-y-2">
      <h3 className="font-medium">Unused codes</h3>
      <ul className="divide-y rounded-md border">
        {list.data.map((code) => {
          const made = grenadaTime(code.created_at, now);
          return (
            <li
              className="focus-visible:ring-ring flex flex-wrap items-start justify-between gap-3 p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
              id={codeRowId(code.id)}
              key={code.id}
              tabIndex={-1}
            >
              <div className="min-w-0">
                <p className="font-medium wrap-anywhere">{code.label}</p>
                <p className="text-muted-foreground text-xs">
                  Made {made}. Expires {grenadaTime(code.expires_at, now)}.
                </p>
              </div>
              <CancelCode codeId={code.id} label={code.label} made={made} />
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <p className="text-muted-foreground text-sm">
          {hidden} older codes are not listed.
        </p>
      ) : null}
    </div>
  );
}
