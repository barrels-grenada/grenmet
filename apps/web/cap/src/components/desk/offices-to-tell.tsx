import type { CapOfficeToTell } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";
import { grenadaTime } from "@/lib/desk/board-time";
import { DISSEMINATION_CHANNEL_LABELS } from "@/lib/desk/dissemination";
import type { OfficeStatus } from "@/lib/desk/offices-to-tell";

/**
 * The offices the Met Office tells of every warning, and which of them have an
 * entry for this one. It reports what is recorded, never that an office does
 * not know. With `onChoose`, an office that is still open has a button that
 * fills in the form.
 */
export function OfficesToTell({
  canManage,
  offices,
  onChoose,
}: {
  /** `cap.settings.manage`: link to the page where the list is kept. */
  canManage: boolean;
  offices: readonly OfficeStatus[];
  onChoose?: (office: CapOfficeToTell) => void;
}) {
  const manage = canManage ? (
    <Link
      className="text-info inline-flex min-h-11 items-center underline"
      href="/desk/settings/offices"
    >
      Change the list of offices
    </Link>
  ) : null;
  if (offices.length === 0) {
    return (
      <div className="text-body-sm">
        <p className="text-muted-foreground">
          The list of offices to tell is empty, so this page cannot show who is
          left. Someone who manages the CAP settings can fill it in.
        </p>
        {manage}
      </div>
    );
  }
  const recorded = offices.filter((office) => office.toldAt).length;
  return (
    <div className="space-y-2">
      <h3 className="font-semibold">
        Offices to tell: {recorded} of {offices.length} recorded
      </h3>
      <ul className="divide-border divide-y">
        {offices.map((office) => (
          <li
            className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2"
            key={office.name}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="block">{office.name}</span>
              <span className="text-body-sm text-muted-foreground block">
                {office.toldAt
                  ? `Told ${grenadaTime(office.toldAt)}`
                  : `Not recorded yet · usually ${DISSEMINATION_CHANNEL_LABELS[office.channel]}`}
              </span>
            </span>
            {onChoose && !office.toldAt ? (
              <Button
                aria-label={`Fill in ${office.name}`}
                className="min-h-11"
                onClick={() => onChoose(office)}
                type="button"
                variant="outline"
              >
                Fill in
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {manage ? <p className="text-body-sm">{manage}</p> : null}
    </div>
  );
}
