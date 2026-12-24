import type { Metadata } from "next";
import Link from "next/link";
import {
  DeskForbidden,
  DeskRefused,
  DeskUnavailable,
} from "@/components/desk/desk-panels";
import { OfficesForm } from "@/components/desk/offices-form";
import { getSettings } from "@/lib/desk/api";
import { requireDeskGate } from "@/lib/desk/gate";
import { reportError } from "@/lib/report-error";

export const metadata: Metadata = { title: "Offices to tell" };
export const dynamic = "force-dynamic";

/**
 * The offices to tell of every warning. It is a page of its own, so a save here
 * never touches the sender details, which appear on every warning.
 */
export default async function OfficesPage() {
  const gate = await requireDeskGate("/desk/settings/offices");
  if (gate.status === "refused") return <DeskRefused email={gate.email} />;
  if (!gate.permissions.settingsManage) {
    return (
      <DeskForbidden
        permission="cap.settings.manage"
        what="the offices to tell"
      />
    );
  }
  let settings: Awaited<ReturnType<typeof getSettings>>;
  try {
    settings = await getSettings(gate.accessToken);
  } catch (error) {
    reportError(error, "cap-desk-offices");
    return <DeskUnavailable what="The offices to tell" />;
  }
  return (
    <div className="space-y-6">
      <Link className="text-body-sm text-info underline" href="/desk/settings">
        Back to CAP settings
      </Link>
      <h1 className="text-2xl font-semibold">Offices to tell</h1>
      <p className="text-body-sm text-muted-foreground max-w-prose">
        The Met Office tells these offices of every warning. The list shows
        under Who was told on each published warning, with what is still open.
        Write a role or an office, not a person’s name or phone number.
      </p>
      {settings.offices_to_tell ? (
        <OfficesForm initial={settings.offices_to_tell} />
      ) : (
        <p className="rounded-lg border p-4" role="status">
          The warning service cannot keep this list yet. It can after its next
          update. The other settings work as usual.
        </p>
      )}
    </div>
  );
}
