import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { EXPIRY_LABELS } from "@/lib/document-shared";
import type { ExpiryState } from "@/lib/parking-expiry";
import { expiryState } from "@/lib/parking-expiry";

const VARIANTS: Record<
  ExpiryState,
  "solid-success" | "solid-warning" | "solid-light"
> = {
  expired: "solid-warning",
  soon: "solid-warning",
  current: "solid-success",
  undated: "solid-light",
};

/** Whether a date has passed, is near or is still far, in words and colour. */
export function ExpiryBadge({
  date,
  today,
}: {
  date: string | null | undefined;
  today: string;
}) {
  const state = expiryState(date, today);
  return <Badge variant={VARIANTS[state]}>{EXPIRY_LABELS[state]}</Badge>;
}
