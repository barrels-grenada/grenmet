import type { ReactNode } from "react";
import { formatLocal } from "@/lib/chart";

interface OfficialProductProps {
  readonly children: ReactNode;
  /** When the issuer published it (ISO 8601). */
  readonly issuedAt?: string;
  /** Who issued it, shown as given: "GMS", "Trinidad and Tobago Met Service". */
  readonly issuer: string;
  /** What the product is: "Marine bulletin", "METAR TGPY". */
  readonly title: string;
  /** Start of the period it covers (ISO 8601). */
  readonly validFrom?: string;
  /** End of the period it covers (ISO 8601). */
  readonly validUntil?: string;
}

function stamp(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : formatLocal(time);
}

/**
 * Frame for a product a met service issued itself (GMS-issued METAR/TAF,
 * warnings, or another service's SIGMET). It names the issuer and the issue
 * and valid times; it never carries model output (use ModelGuidance).
 */
export function OfficialProduct({
  children,
  issuedAt,
  issuer,
  title,
  validFrom,
  validUntil,
}: OfficialProductProps) {
  return (
    <section
      aria-label={`${title}, issued by ${issuer}`}
      className="bg-card space-y-3 rounded-md border p-4"
      data-slot="official-product"
    >
      <header className="space-y-1">
        <p className="text-primary text-xs font-medium tracking-wide uppercase">
          Official product
        </p>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-muted-foreground text-sm">
          Issued by <strong>{issuer}</strong>
          {issuedAt ? <>, issued {stamp(issuedAt)}</> : null}
          {validFrom ? <>, valid from {stamp(validFrom)}</> : null}
          {validUntil ? <>, valid until {stamp(validUntil)}</> : null}
        </p>
      </header>
      {children}
    </section>
  );
}
