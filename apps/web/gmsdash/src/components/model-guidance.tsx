import type { ReactNode } from "react";

export const MODEL_GUIDANCE_LABEL = "Model guidance, not an official forecast";

interface ModelGuidanceProps {
  /** Source line, e.g. the ECMWF CC-BY-4.0 attribution from the API. */
  readonly attribution?: string;
  readonly children: ReactNode;
  /** Model and run, e.g. "ECMWF IFS, run of 16 Dec 12:00". */
  readonly source?: string;
  readonly title: string;
}

/**
 * Frame for raw numerical model output. The label is fixed text so no page can
 * present guidance as an official forecast or warning.
 */
export function ModelGuidance({
  attribution,
  children,
  source,
  title,
}: ModelGuidanceProps) {
  return (
    <section
      aria-label={`${title}, ${MODEL_GUIDANCE_LABEL.toLowerCase()}`}
      className="space-y-3 rounded-md border border-dashed p-4"
      data-slot="model-guidance"
    >
      <header className="space-y-1">
        <p
          className="bg-muted inline-block rounded-md border px-2 py-0.5 text-xs font-medium"
          role="note"
        >
          {MODEL_GUIDANCE_LABEL}
        </p>
        <h2 className="text-lg font-semibold">{title}</h2>
        {source ? (
          <p className="text-muted-foreground text-sm">{source}</p>
        ) : null}
      </header>
      {children}
      {attribution ? (
        <p className="text-muted-foreground text-xs">{attribution}</p>
      ) : null}
    </section>
  );
}
