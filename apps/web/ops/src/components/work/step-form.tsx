import { randomUUID } from "node:crypto";
import type { WorkOrderPublic } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { BUTTON } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";

export const workAt = (org: string, id: string) =>
  `/api/org/${encodeURIComponent(org)}/work/${encodeURIComponent(id)}`;

/** A form for one step; it carries the version of the order it was made from. */
export function StepForm({
  children,
  className,
  order,
  org,
  step,
  words,
}: Readonly<{
  children?: ReactNode;
  className?: string;
  order: Pick<WorkOrderPublic, "id" | "number" | "version">;
  org: string;
  step: "close" | "give" | "pause" | "return" | "start" | "take";
  words: string;
}>) {
  return (
    <KeptForm
      action={`${workAt(org, order.id)}/${step}`}
      className={className}
      comesBack={children !== undefined}
      last={step === "close"}
      // FastAPI takes no key for giving it out: the version stops a second one.
      once={step === "give" ? undefined : randomUUID()}
    >
      <input name="version" type="hidden" value={order.version} />
      {children}
      <button className={BUTTON} type="submit">
        {words} <span className="sr-only">{order.number}</span>
      </button>
    </KeptForm>
  );
}
