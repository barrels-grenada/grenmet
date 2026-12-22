import { UnusedCodeRow } from "@/components/devices/unused-code-row";
import { grenadaTime } from "@/lib/push-agents";
import { listUnusedCodes } from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";

/** Streams in behind Suspense. A failed read says so; it never shows as none. */
export async function UnusedCodesSection({
  accessToken,
  canCancel,
  organisationId,
  organisationName,
}: {
  accessToken: string;
  canCancel: boolean;
  organisationId: string;
  organisationName: string;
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
      <p className="text-muted-foreground text-sm">
        No code is waiting to be used.
      </p>
    );
  }
  const now = new Date();
  const hidden = list.count - list.data.length;
  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border">
        {list.data.map((code) => (
          <UnusedCodeRow
            canCancel={canCancel}
            codeId={code.id}
            key={code.id}
            label={code.label}
            made={grenadaTime(code.created_at, now)}
            organisationName={organisationName}
            until={grenadaTime(code.expires_at, now)}
          />
        ))}
      </ul>
      {hidden > 0 ? (
        <p className="text-muted-foreground text-sm">
          Only the newest {list.data.length} are shown. {hidden} more are not
          listed.
        </p>
      ) : null}
    </div>
  );
}
