import type { GmsProTaf } from "@barrelsgd/api-client";
import { OfficialProduct } from "@/components/official-product";

/** The issuer of every TAF here: GMS issues them, GMS Pro only shows them. */
export const TAF_ISSUER = "Grenada Meteorological Service";

interface TafListProps {
  readonly tafs: readonly GmsProTaf[];
}

/**
 * One OfficialProduct frame per TAF in force. There is none after a
 * cancellation, or while the only TAF issued has yet to begin.
 */
export function TafList({ tafs }: TafListProps) {
  if (tafs.length === 0) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        No TAF is in force. One that was issued ahead appears when it begins.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {tafs.map((taf) => (
        <OfficialProduct
          issuedAt={taf.issued_at}
          issuer={TAF_ISSUER}
          key={`${taf.aerodrome}-${taf.issued_at}`}
          title={`${taf.message_type} ${taf.aerodrome}`}
          validUntil={taf.valid_to}
        >
          <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
            {taf.text}
          </pre>
        </OfficialProduct>
      ))}
    </div>
  );
}
