"use client";

import { useState } from "react";
import { BUTTON, LINK } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import type { Again } from "@/lib/actions";
import { unchangedEdit } from "@/lib/maintenance/inputs";
import { NO_CHANGES } from "@/lib/maintenance/pages";

function updateUntouchedFields(
  form: HTMLFormElement,
  original: Record<string, string>,
  { fields, now }: Again,
  submitted: FormData
) {
  for (const [name, value] of Object.entries(fields ?? {})) {
    if (name === "in_service" || value === original[name]) continue;
    const field = form.elements.namedItem(name);
    if (
      !(
        field instanceof HTMLInputElement ||
        field instanceof HTMLTextAreaElement ||
        field instanceof HTMLSelectElement
      ) ||
      field.value !== original[name] ||
      submitted.get(name) !== original[name]
    )
      continue;
    if (
      field instanceof HTMLSelectElement &&
      !Array.from(field.options).some((option) => option.value === value)
    ) {
      const label = name === "asset_id" ? "Asset" : "Template";
      field.add(
        new Option(
          now?.find((entry) => entry.label === label)?.text ?? label,
          value
        )
      );
    }
    field.value = value;
  }
}

export function VersionedSave({
  action,
  back,
  label,
  version,
  original,
  children,
}: {
  action: string;
  back: string;
  label: string;
  version: number;
  original?: Record<string, string>;
  children: React.ReactNode;
}) {
  const [seen, setSeen] = useState(String(version));
  const [conflict, setConflict] = useState<{
    review: Again;
    submitted: FormData;
  }>();
  const review = conflict?.review;
  const { fields, seen: currentVersion } = review ?? {};
  const [accepted, setAccepted] = useState(false);
  const [baseline, setBaseline] = useState(original);
  return (
    <KeptForm
      action={action}
      className="max-w-xl space-y-3"
      overtaken={(again, submitted) => {
        setConflict({ review: again, submitted });
        setAccepted(false);
      }}
      unchanged={(data) => (unchangedEdit(data) ? NO_CHANGES : undefined)}
    >
      <input name="version" type="hidden" value={seen} />
      {baseline ? (
        <input name="original" type="hidden" value={JSON.stringify(baseline)} />
      ) : null}
      {children}
      {review?.now ? (
        <section
          aria-label="Current record"
          className="space-y-2 rounded-md border p-4"
        >
          <h2 className="font-semibold">What it says now</h2>
          <dl className="space-y-2 wrap-anywhere">
            {review.now.map(({ label: field, text }) => (
              <div key={field}>
                <dt className="font-medium">{field}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            <a className={LINK} href={back} rel="noopener" target="_blank">
              Open current record
            </a>
            {currentVersion && fields && baseline && conflict && !accepted ? (
              <button
                className={LINK}
                onClick={({ currentTarget }) => {
                  if (!currentTarget.form) return;
                  updateUntouchedFields(
                    currentTarget.form,
                    baseline,
                    review,
                    conflict.submitted
                  );
                  setBaseline(fields);
                  setSeen(currentVersion);
                  setAccepted(true);
                }}
                type="button"
              >
                Keep my changes
              </button>
            ) : null}
          </div>
          {accepted ? (
            <p role="status">
              Your changes are ready to save against this version.
            </p>
          ) : null}
        </section>
      ) : null}
      <button
        className={`${BUTTON} disabled:opacity-50`}
        disabled={Boolean(review && !accepted)}
        type="submit"
      >
        {label}
      </button>
    </KeptForm>
  );
}
