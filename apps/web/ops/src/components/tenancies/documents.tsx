"use client";

import { useState } from "react";
import { BUTTON, FIELD } from "@/components/controls";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { PhotoField } from "@/components/photo-field";

/** Adds one picture of a document. The picture goes out as soon as it is chosen. */
export function AddDocument({
  action,
  photos,
}: Readonly<{
  action: string;
  /** `/api/photos/<org>`. */
  photos: string;
}>) {
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState("");
  return (
    <Fold title="Add a document">
      <KeptForm action={action} className={CARD}>
        <noscript>
          <p>Adding a picture needs scripts in this browser.</p>
        </noscript>
        <PhotoField
          about="The document"
          address={photos}
          busy={busy}
          ids={ids}
          most={1}
          onBusy={setBusy}
          onChange={setIds}
          product="tenancies"
        />
        <label className="block">
          Kind
          <select
            className={FIELD}
            name="kind"
            onChange={(event) => setKind(event.target.value)}
            required
            value={kind}
          >
            <option value="">Choose…</option>
            <option value="agreement">Agreement</option>
            <option value="insurance">Insurance</option>
            <option value="other">Something else</option>
          </select>
        </label>
        <label className="block">
          {kind === "insurance"
            ? "Last day of the insurance"
            : "Last day (optional)"}
          <input
            className={FIELD}
            name="expiry_date"
            required={kind === "insurance"}
            type="date"
          />
          <span className="text-muted-foreground">
            As it stands on the document. Reminders go out 60, 30 and 7 days
            before an insurance ends.
          </span>
        </label>
        <button className={BUTTON} disabled={busy} type="submit">
          Add the document
        </button>
      </KeptForm>
    </Fold>
  );
}
