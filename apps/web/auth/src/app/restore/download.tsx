"use client";

import type { PersonalExportWithProof } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useState } from "react";
import { errorBoxClass, textLinkClass } from "@/components/form-styles";
import type { ClosingShown } from "@/lib/closed-account-cookie";

type Format = NonNullable<PersonalExportWithProof["format"]>;
const FAILED = "We could not make your file. Try again in a moment.";

function refusal(response: Response) {
  switch (response.status) {
    case 400:
      return "This check has ended. Ask for a new code to download your data.";
    case 409:
      return "This account can no longer be restored with this code. The download is unavailable.";
    case 429: {
      const seconds = Number(response.headers.get("Retry-After"));
      // A minute or less is the limit on requests, not the one on downloads.
      if (!Number.isFinite(seconds) || seconds <= 60)
        return "Too many requests. Try again in a minute.";
      const when = new Date(Date.now() + seconds * 1000).toLocaleString(
        undefined,
        { dateStyle: "medium", timeStyle: "medium" }
      );
      return `You can make 20 requests an hour and five downloads in 24 hours. Try again after ${when}.`;
    }
    default:
      return FAILED;
  }
}

export function Download({
  closing,
  busy,
}: {
  readonly closing: ClosingShown;
  readonly busy: boolean;
}) {
  const [making, setMaking] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function download(format: Format) {
    if (busy || making) return;
    setMaking(true);
    setError("");
    setSaved(false);
    try {
      const response = await fetch("/restore/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...closing, format }),
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) {
        setError(refusal(response));
        return;
      }
      const type = format === "html" ? "text/html" : "application/json";
      if (
        !response.headers
          .get("content-disposition")
          ?.startsWith("attachment") ||
        response.headers.get("content-type")?.split(";")[0] !== type
      ) {
        setError(FAILED);
        return;
      }
      const file = await response.blob();
      if (!file.size) {
        setError(FAILED);
        return;
      }
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      link.href = url;
      link.download = `barrels-your-data.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSaved(true);
    } catch {
      setError(FAILED);
    } finally {
      setMaking(false);
    }
  }
  return (
    <section className="border-border mt-6 space-y-3 border-t pt-5">
      <h2 className="text-foreground font-semibold">Download your data</h2>
      <p className="text-muted-foreground text-body">
        Save a copy without reopening your account. Keep it somewhere private.
      </p>
      {(["html", "json"] as const).map((format) => (
        <Button
          aria-disabled={busy || making}
          className="h-auto min-h-11 w-full rounded-xl whitespace-normal"
          key={format}
          onClick={() => void download(format)}
          type="button"
          variant="outline"
        >
          {format === "html"
            ? "Readable page (HTML)"
            : "File for another service (JSON)"}
        </Button>
      ))}
      <p className="text-muted-foreground text-body" role="status">
        {making ? "Making your file…" : null}
        {saved
          ? "Your download has started. Look in your downloads folder."
          : null}
      </p>
      {error ? (
        <div className={errorBoxClass} role="alert">
          {error}{" "}
          <a className={textLinkClass} href="/restore">
            Start again
          </a>
        </div>
      ) : null}
    </section>
  );
}
