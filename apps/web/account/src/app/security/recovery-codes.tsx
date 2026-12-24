"use client";
import { useState } from "react";

export function RecoveryCodes({ codes }: { codes: readonly string[] }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const text = codes.join("\n");

  return (
    <div className="space-y-3">
      <ul className="border-border bg-muted grid grid-cols-2 gap-2 rounded-lg border p-4 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button
          className="border-border text-foreground hover:bg-muted inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopy("copied");
            } catch {
              // The browser refused. Never report it: the text is the codes.
              setCopy("failed");
            }
          }}
          type="button"
        >
          {copy === "copied" ? "Copied" : "Copy"}
        </button>
        <a
          className="border-border text-foreground hover:bg-muted inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition"
          download="grenmet-recovery-codes.txt"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}
        >
          Download
        </a>
      </div>
      {copy === "failed" ? (
        <p className="text-destructive text-sm" role="alert">
          The codes were not copied. Download them, or write them down.
        </p>
      ) : null}
      <p className="text-muted-foreground text-sm">
        Write them down or save the file somewhere safe that is not on this
        device. Each code works once, in place of an authenticator code. Anyone
        who has a code can sign in without your phone.
      </p>
    </div>
  );
}
