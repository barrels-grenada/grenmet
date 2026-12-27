import { requestStaffAccessAction } from "@/app/staff-access/actions";
import { PageAccountField } from "@/components/page-account";
import { SettingsRow, SettingsSection } from "@/components/settings-rows";
import { formatDate } from "@/lib/format-date";

/**
 * Public accounts ask for GAA/GMS staff access here (ADR-0017); only accounts
 * that ask appear in GMS Admin's staff setup and approval queue.
 */
export function StaffAccess({ requestedAt }: { requestedAt: string | null }) {
  return (
    <SettingsSection title="Staff access">
      {requestedAt ? (
        <SettingsRow
          description={`Requested ${formatDate(requestedAt, "America/Grenada")}. An administrator will link your employee record and approve it.`}
          title="Request sent"
        />
      ) : (
        <SettingsRow
          action={
            <form action={requestStaffAccessAction}>
              <PageAccountField />
              <button
                className="border-border text-foreground hover:bg-muted rounded-lg border px-3 py-1.5 text-sm font-medium transition"
                type="submit"
              >
                Request staff access
              </button>
            </form>
          }
          description="Work at GAA or GMS? Ask for access to staff tools such as GMS Admin."
          title="Staff tools"
        />
      )}
    </SettingsSection>
  );
}
