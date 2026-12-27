"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { useEffect, useId, useState } from "react";
import {
  GmsCatalogueBoundary,
  useGmsCatalogue,
} from "@/components/cap/gms-catalogue";
import { capDeskHref } from "@/lib/cap-desk-paths";
import { colourLabel } from "@/lib/cap-levels";
import { useCapDeskUrl } from "@/navigation/cap-desk-navigation";
import { useIbfSuggestion } from "./use-ibf-suggestion";

export const WARNING_LEVELS = ["yellow", "orange", "red"] as const;
export type WarningLevel = (typeof WARNING_LEVELS)[number];
/** FastAPI refuses an override reason shorter than this (cap/escalation.py). */
export const MIN_OVERRIDE_REASON = 10;

/**
 * Raise a GMS alert to a CAP warning (ADR-0051). `onRaise` saves the alert
 * draft, asks FastAPI for the pre-filled CAP draft and resolves to its id, or
 * to an error message. The green alert itself is left in force.
 */
function RaiseToWarningDialogContent({
  allowed = true,
  onOpenChange,
  onRaise,
  onShown,
  open,
  kind = "",
  likelihood,
  impact,
}: {
  /** False once the account may no longer raise a warning: the text stays, nothing is sent. */
  allowed?: boolean;
  onOpenChange: (open: boolean) => void;
  /** The alert kind and its saved answers, to compare the colour with the matrix. */
  kind?: string;
  likelihood?: string;
  impact?: string;
  onRaise: (
    level: WarningLevel,
    overrideReason?: string
  ) => Promise<
    { alertId: string } | { error: string; existingAlertId?: string }
  >;
  /**
   * Told that the question is on the screen, and when it leaves it for any reason.
   * Not told when the catalogue cannot be read: then there is no question.
   */
  onShown?: (shown: boolean) => void;
  open: boolean;
}) {
  useEffect(() => {
    if (!(open && onShown)) return;
    onShown(true);
    return () => onShown(false);
  }, [onShown, open]);
  const catalogue = useGmsCatalogue();
  const router = useRouter();
  const deskUrl = useCapDeskUrl();
  const [level, setLevel] = useState<WarningLevel>("yellow");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [existingAlertId, setExistingAlertId] = useState("");
  const [reason, setReason] = useState("");
  const [levelChosen, setLevelChosen] = useState(false);
  const reasonId = useId();
  const state = useIbfSuggestion(kind, likelihood, impact);
  const suggested = state.status === "ready" ? state.suggestion.colour : null;
  // Until the forecaster picks a colour, follow the matrix when it asks for a warning.
  const shownLevel: WarningLevel =
    !levelChosen && suggested && suggested !== "green" ? suggested : level;
  const needsReason = suggested !== null && shownLevel !== suggested;
  // When the matrix could not be read, the forecaster may still explain the choice.
  const reasonOptional = state.status === "failed";
  const showReason = needsReason || reasonOptional;
  const trimmedReason = reason.trim();
  const reasonMissing = needsReason
    ? trimmedReason.length < MIN_OVERRIDE_REASON
    : reasonOptional &&
      trimmedReason.length > 0 &&
      trimmedReason.length < MIN_OVERRIDE_REASON;
  const suggestionLoading = state.status === "loading";

  function openWarningDraft(alertId: string) {
    onOpenChange(false);
    router.push(capDeskHref(`/cap/admin/${alertId}`, deskUrl) as Route);
  }

  async function confirm() {
    if (!allowed || reasonMissing || suggestionLoading) return;
    setPending(true);
    setError("");
    setExistingAlertId("");
    try {
      const result = await onRaise(
        shownLevel,
        showReason && trimmedReason ? trimmedReason : undefined
      );
      if ("error" in result) {
        setError(result.error);
        setExistingAlertId(result.existingAlertId ?? "");
        return;
      }
      openWarningDraft(result.alertId);
    } catch {
      // A rejected call must not leave the dialog stuck on pending.
      setError("Could not raise the warning. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogTitle>Raise to warning</AlertDialogTitle>
        <AlertDialogDescription>
          This saves the alert as a draft, then opens a new CAP warning draft
          filled in from it. Nothing is published until the warning is approved
          and published in CAP. The green alert stays in force until you
          withdraw it.
        </AlertDialogDescription>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Warning colour</legend>
          {WARNING_LEVELS.map((option) => (
            <label className="flex items-center gap-2 text-sm" key={option}>
              <input
                checked={shownLevel === option}
                name="warning-level"
                onChange={() => {
                  setLevel(option);
                  setLevelChosen(true);
                }}
                type="radio"
                value={option}
              />
              <span className="capitalize">{option}</span>
            </label>
          ))}
        </fieldset>
        {suggested ? (
          <p className="text-sm" data-testid="matrix-suggestion">
            The impact matrix suggests {colourLabel(catalogue, suggested)}.
          </p>
        ) : null}
        {showReason ? (
          <div className="space-y-2">
            <Label htmlFor={reasonId}>
              {needsReason
                ? "Reason for choosing a different colour (required)"
                : "Reason for choosing this colour (optional)"}
            </Label>
            <Textarea
              id={reasonId}
              onChange={(event) => setReason(event.target.value)}
              value={reason}
            />
            <p className="text-muted-foreground text-xs">
              Internal only. The reason is saved and audited for GMS review. It
              is never published and does not go into the public alert text.
              {needsReason ? "Write" : "If you write one, use"} at least{" "}
              {MIN_OVERRIDE_REASON} characters.
            </p>
          </div>
        ) : null}
        {suggestionLoading ? (
          <p className="text-muted-foreground text-sm">
            Checking the impact matrix…
          </p>
        ) : null}
        {reasonOptional ? (
          <p className="text-muted-foreground text-sm">
            The impact matrix could not be read, so the colour was not compared
            with it.
          </p>
        ) : null}
        {allowed ? null : (
          <p className="text-destructive text-sm" role="alert">
            This account may no longer raise a warning. What you wrote stays
            here until you close this question.
          </p>
        )}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {existingAlertId ? (
          <button
            className="text-left text-sm underline"
            onClick={() => openWarningDraft(existingAlertId)}
            type="button"
          >
            Open the existing warning draft
          </button>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={!allowed || pending || reasonMissing || suggestionLoading}
            onClick={(event) => {
              // Keep the dialog open until the warning draft exists.
              event.preventDefault();
              void confirm();
            }}
          >
            {pending ? "Raising…" : "Raise to warning"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Shows a message in place of this panel when the GMS catalogue cannot load. */
export function RaiseToWarningDialog(
  props: ComponentProps<typeof RaiseToWarningDialogContent>
) {
  return (
    <GmsCatalogueBoundary>
      <RaiseToWarningDialogContent {...props} />
    </GmsCatalogueBoundary>
  );
}
