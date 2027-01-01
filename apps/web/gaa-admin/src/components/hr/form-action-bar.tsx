"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Spinner } from "@barrelsgd/ui/components/ui/spinner";
import { Download, RotateCcw, Save, Send } from "lucide-react";
import type { ReactNode } from "react";
import { useRef } from "react";
import { useKeepFocus } from "@/hooks/use-keep-focus";

interface FormActionBarProps {
  isSaving?: boolean;
  isSubmitting?: boolean;
  onDownloadPdf: () => void;
  onReset: () => void;
  /** Omit to hide the Save button (e.g. print-only editors with no draft). */
  onSave?: () => void;
  /** Omit to hide the Submit button (e.g. print-only editors). */
  onSubmit?: () => void;
  saveDisabled?: boolean;
  /** Short status note, e.g. "Draft saved just now". */
  statusHint?: ReactNode;
  submitDisabled?: boolean;
  submitLabel?: string;
}

/**
 * Unified action bar for document editors: Reset · Save (draft) · Download PDF ·
 * Submit. Submit is the primary action; Save persists a server-side draft. Save
 * and Submit are hidden when their handlers are omitted (print-only editors).
 * Email is not a button here — it is sent automatically once an approved
 * request reaches HR.
 */
export function FormActionBar({
  onReset,
  onSave,
  onSubmit,
  onDownloadPdf,
  isSaving = false,
  isSubmitting = false,
  statusHint,
  saveDisabled = false,
  submitDisabled = false,
  submitLabel = "Submit",
}: FormActionBarProps) {
  const busy = isSaving || isSubmitting;
  const bar = useRef<HTMLDivElement>(null);
  const rememberFocus = useKeepFocus(busy, bar);

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3"
      ref={bar}
      tabIndex={-1}
    >
      <p className="text-muted-foreground min-h-5 text-xs">{statusHint}</p>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={busy}
          onClick={onReset}
          size="sm"
          type="button"
          variant="ghost"
        >
          <RotateCcw data-icon="inline-start" />
          Reset
        </Button>
        {onSave ? (
          <Button
            disabled={busy || saveDisabled}
            onClick={onSave}
            onClickCapture={rememberFocus}
            size="sm"
            type="button"
            variant="outline"
          >
            {isSaving ? (
              <Spinner className="size-4" data-icon="inline-start" />
            ) : (
              <Save data-icon="inline-start" />
            )}
            {isSaving ? "Saving…" : "Save"}
          </Button>
        ) : null}
        <Button
          disabled={busy}
          onClick={onDownloadPdf}
          size="sm"
          type="button"
          variant="outline"
        >
          <Download data-icon="inline-start" />
          Download PDF
        </Button>
        {onSubmit ? (
          <Button
            disabled={busy || submitDisabled}
            onClick={onSubmit}
            onClickCapture={rememberFocus}
            size="sm"
            type="button"
          >
            {isSubmitting ? (
              <Spinner className="size-4" data-icon="inline-start" />
            ) : (
              <Send data-icon="inline-start" />
            )}
            {isSubmitting ? "Submitting…" : submitLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
