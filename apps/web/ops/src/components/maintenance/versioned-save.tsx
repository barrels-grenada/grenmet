"use client";

import { useState } from "react";
import { BUTTON, LINK } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import type { Again } from "@/lib/actions";

export function VersionedSave({
  action,
  back,
  label,
  version,
  names,
  once,
  uncertain,
  children,
}: {
  action: string;
  back: string;
  label: string;
  version: number;
  names?: Record<string, string>;
  once?: string;
  uncertain?: string;
  children: React.ReactNode;
}) {
  const [seen, setSeen] = useState(String(version));
  const [review, setReview] = useState<Again>();
  const [accepted, setAccepted] = useState(false);
  return (
    <KeptForm
      action={action}
      className="max-w-xl space-y-3"
      comesBack={Boolean(once)}
      once={once}
      overtaken={(again) => {
        setReview(again);
        setAccepted(false);
      }}
      uncertain={uncertain}
      uncertainRead={uncertain ? back : undefined}
    >
      <input name="version" type="hidden" value={seen} />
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
                <dd>
                  {field === "Asset" || field === "Template"
                    ? (names?.[text] ?? text)
                    : text}
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            <a className={LINK} href={back} rel="noopener" target="_blank">
              Open current record
            </a>
            {review.seen && !accepted ? (
              <button
                className={LINK}
                onClick={() => {
                  setSeen(review.seen ?? seen);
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
