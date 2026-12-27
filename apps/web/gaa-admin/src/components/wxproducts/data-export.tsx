"use client";

import { useAuthGetEffectiveAccess } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { useId, useState } from "react";
import { downloadBlob } from "@/components/document/pdf-preview";
import { reportError } from "@/lib/report-error";
import type { ExportFormat, ExportKind } from "@/lib/wxproducts/data-export";
import {
  EXPORT_PERMISSION,
  exportErrorMessage,
  exportFilename,
  exportRange,
  exportUrl,
} from "@/lib/wxproducts/data-export";

const MEDIA_TYPE: Record<ExportFormat, string> = {
  csv: "text/csv",
  json: "application/json",
};

const COPY: Record<ExportKind, { title: string; hint: string }> = {
  products: {
    title: "Export published products",
    hint: "Every published product revision in the UTC dates you choose, with its forecaster name and fields.",
  },
  register: {
    title: "Export register observations",
    hint: "Register observations in the UTC dates you choose. Observer initials are left out.",
  },
};

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Download a CSV or JSON copy of the weather products or the wxRegister.
 * Shown only to people holding the export key; the API still refuses anyone
 * else, so a stale button cannot widen access. The file is fetched through the
 * same-origin proxy and saved from memory, never from a URL in the page.
 */
export function DataExport({ kind }: { kind: ExportKind }) {
  const access = useAuthGetEffectiveAccess();
  const id = useId();
  const [from, setFrom] = useState(() =>
    isoDay(new Date(Date.now() - 29 * 86_400_000))
  );
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : undefined;

  // The server reads the role grant without assignment scope, so match it with
  // the all-scope keys (as hr-setup-tabs does), not department-scoped ones.
  const allowed =
    access.data?.is_superuser === true ||
    access.data?.all_scope_permission_keys?.includes(
      EXPORT_PERMISSION[kind]
    ) === true;
  if (!allowed) return null;

  async function download() {
    setError("");
    const range = exportRange(from, to);
    if (!range.ok) {
      setError(range.message);
      return;
    }
    setBusy(true);
    try {
      // Plain fetch, not the generated client: the file is raw bytes to save
      // (HR PDF precedent). The API caps rows at 200,000 and answers 413 first.
      const response = await fetch(exportUrl(kind, range, format), {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) {
        setError(exportErrorMessage(response.status));
        return;
      }
      const contentType = response.headers
        .get("Content-Type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
      if (contentType !== MEDIA_TYPE[format]) {
        void response.body?.cancel().catch(() => undefined);
        setError(exportErrorMessage(0));
        return;
      }
      downloadBlob(
        await response.blob(),
        exportFilename(kind, from, to, format)
      );
    } catch (caught) {
      reportError(caught, "wxproducts");
      setError(exportErrorMessage(0));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="bg-card text-card-foreground space-y-3 rounded-lg border p-4"
    >
      <div className="space-y-1">
        <h2 className="text-heading-sm font-semibold" id={`${id}-title`}>
          {COPY[kind].title}
        </h2>
        <p className="text-muted-foreground text-sm">{COPY[kind].hint}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={`${id}-from`}>First date</Label>
          <Input
            aria-describedby={describedBy}
            id={`${id}-from`}
            onChange={(event) => setFrom(event.target.value)}
            type="date"
            value={from}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-to`}>Last date</Label>
          <Input
            aria-describedby={describedBy}
            id={`${id}-to`}
            onChange={(event) => setTo(event.target.value)}
            type="date"
            value={to}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-format`}>Format</Label>
          <NativeSelect
            id={`${id}-format`}
            onChange={(event) => setFormat(event.target.value as ExportFormat)}
            value={format}
          >
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </NativeSelect>
        </div>
        <Button
          aria-busy={busy}
          disabled={busy}
          onClick={download}
          type="button"
        >
          {busy ? "Preparing…" : "Download"}
        </Button>
      </div>
      {error ? (
        <p className="text-destructive text-sm" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
