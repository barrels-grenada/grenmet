import type { GmsProWarning } from "@barrelsgd/api-client";
import { OfficialProduct } from "@/components/official-product";
import { TAF_ISSUER } from "@/components/taf-list";

/**
 * Public CAP warnings in effect, newest first, as GMS published them. A short
 * list for the dashboard; the issuing text is the headline, not a rewrite.
 */
export function WarningsPanel({
  warnings,
}: Readonly<{ warnings: readonly GmsProWarning[] | null }>) {
  if (warnings === null) {
    return (
      <p className="text-destructive text-sm" role="alert">
        Warnings could not be loaded just now. Try again in a moment.
      </p>
    );
  }
  if (warnings.length === 0) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        No public GMS warnings are in effect.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {warnings.map((warning) => (
        <OfficialProduct
          issuedAt={warning.sent}
          issuer={TAF_ISSUER}
          key={warning.identifier}
          title={warning.event}
          validUntil={warning.expires ?? undefined}
        >
          <p className="text-sm font-medium">{warning.headline}</p>
          <p className="text-muted-foreground text-sm">
            {warning.severity}
            {warning.aviation ? ", aviation" : ""}
            {warning.areas.length > 0 ? `, ${warning.areas.join(", ")}` : ""}
          </p>
        </OfficialProduct>
      ))}
    </div>
  );
}
