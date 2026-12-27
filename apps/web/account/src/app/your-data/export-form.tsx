"use client";

import {
  authDownloadMyData,
  createClient,
  getApiClientConfig,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";
import { useRef, useState } from "react";
import { ConfirmItsYou } from "@/components/confirm-its-you";
import {
  errorBoxClass,
  noticeBoxClass,
  textLinkClass,
} from "@/components/form-styles";
import { usePageAccount } from "@/components/page-account";
import { SignInAgainForm } from "@/components/sign-in-again-form";
import type { ConfirmProofNeeds } from "@/lib/account-api-client";
import { ensureSameOriginApiClient } from "@/lib/api-client-setup";
import { ACCOUNT_CHANGED, PAGE_ACCOUNT_HEADER } from "@/lib/page-account";
import type { ExportFormat } from "@/lib/personal-export";
import {
  exportFileName,
  isExpectedFile,
  limitMessage,
} from "@/lib/personal-export";
import { MFA_ENROLMENT_REQUIRED_CODE } from "@/lib/reauth";
import { reportError } from "@/lib/report-error";
import { exportProofAction } from "./actions";

const RECENT_SIGN_IN_REQUIRED = "recent_sign_in_required";
const SAVED = "Your download has started. Look in your downloads folder.";
const FAILED = "We could not make your file. Try again in a moment.";
const SIGNED_OUT =
  "Your sign-in has ended. Sign in again, then download your data.";
const CONFIRM_FALLBACK =
  "For your safety, confirm it's you before downloading your data.";

/** How the API's sentence begins for staff whose sign-in skipped the authenticator. */
const AUTHENTICATOR_SKIPPED = "Sign in again with your authenticator";

/**
 * Staff accounts need two-step sign-in. With an authenticator the way on is to sign in
 * again, a form on this page; with none, Security has the setup.
 */
const TWO_STEP = {
  authenticator: {
    message:
      "Your staff account needs a sign-in with your authenticator for this. Signing in again signs you out on every device first, then brings you back here.",
  },
  enrol: {
    link: "Set up two-step verification",
    message:
      "Your staff account needs two-step verification for this. Set it up in Security, sign in again with it, then come back here.",
  },
} as const;

type Outcome =
  | { readonly kind: "idle" }
  | { readonly kind: "saved" }
  | { readonly kind: "two-step"; readonly need: keyof typeof TWO_STEP }
  | { readonly kind: "limited"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "confirm";
      readonly format: ExportFormat;
      readonly message: string;
      readonly proof: ConfirmProofNeeds;
    };

/** The API's `code` and `detail` of a refusal, when they are strings. Never logged. */
function refusalOf(body: unknown): { code: string | null; detail: string } {
  if (typeof body !== "object" || body === null) {
    return { code: null, detail: "" };
  }
  const code = "code" in body ? body.code : undefined;
  const detail = "detail" in body ? body.detail : undefined;
  return {
    code: typeof code === "string" ? code : null,
    detail: typeof detail === "string" ? detail.trim() : "",
  };
}

/** With `parseAs: "blob"` the body is the file itself, not what the contract says is in it. */
function isFile(body: unknown): body is Blob {
  return typeof body === "object" && body !== null && "arrayBuffer" in body;
}

/** The sentence for a failure. One that nobody expects is reported, by its status only. */
function failureText(status: number): string {
  if (status === 401) return SIGNED_OUT;
  reportError(
    new Error(`Download of your data failed with status ${status}`),
    "account-export"
  );
  return FAILED;
}

/** Which two-step sign-in the API's two sentences ask for. Null for any other. */
function twoStepNeed(detail: string): keyof typeof TWO_STEP | null {
  if (detail.includes(MFA_ENROLMENT_REQUIRED_CODE)) return "enrol";
  return detail.startsWith(AUTHENTICATOR_SKIPPED) ? "authenticator" : null;
}

/**
 * What a refusal asks of the person. A 403: "Confirm it's you" for an old sign-in, or
 * the two-step sign-in that a staff account needs. A 412 of our own proxy: the page
 * was opened for another account. Null for any other refusal: it is a
 * plain failure, and it is reported.
 */
async function refusedOutcome(
  status: number,
  body: unknown,
  format: ExportFormat,
  account: string
): Promise<Outcome | null> {
  const { code, detail } = refusalOf(body);
  if (status === 412 && code === ACCOUNT_CHANGED) {
    return { kind: "failed", message: detail || FAILED };
  }
  if (status !== 403) return null;
  if (code === RECENT_SIGN_IN_REQUIRED) {
    const proof = await exportProofAction(account);
    if (proof === "signed-out") return { kind: "failed", message: SIGNED_OUT };
    if (!proof) return { kind: "failed", message: FAILED };
    if ("refused" in proof) return { kind: "failed", message: proof.refused };
    return {
      format,
      kind: "confirm",
      message: detail || CONFIRM_FALLBACK,
      proof,
    };
  }
  const need = twoStepNeed(detail);
  return need ? { kind: "two-step", need } : null;
}

/** Hands the file to the browser as a download, then lets go of it. */
function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** What the status line says: the saved notice, or the limit. */
function statusOf(outcome: Outcome): string {
  if (outcome.kind === "saved") return SAVED;
  if (outcome.kind === "limited") return outcome.message;
  return "";
}

const BUTTON_CLASS =
  "min-h-11 w-full px-5 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:w-auto";

/**
 * The two downloads of "Download your data" (#2921). The browser posts to this
 * app's own proxy, which adds the token, so the token never reaches the browser and
 * nothing about the download is a GET address. The file comes back as a download with
 * the API's name and type. While one is made, and while "Confirm it's you" is being
 * checked, both buttons are locked: the pressed one keeps the focus (`aria-disabled`,
 * not `disabled`, so nothing is lost from the page) and no second request goes out.
 */
export function ExportForm() {
  const account = usePageAccount();
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });
  const [checking, setChecking] = useState(false);
  const working = useRef(false);
  const checkOpen = useRef(false);

  /** A download from the pressed button, or the one that goes on once the check passed. */
  async function download(
    format: ExportFormat,
    confirmed = false
  ): Promise<void> {
    if (working.current || (checkOpen.current && !confirmed)) return;
    working.current = true;
    setBusy(format);
    setOutcome({ kind: "idle" });
    try {
      ensureSameOriginApiClient();
      const { data, error, response } = await authDownloadMyData({
        body: { format },
        // The proxy makes the file only for the account the page was opened for.
        client: createClient({
          baseURL: getApiClientConfig().baseURL,
          headers: { [PAGE_ACCOUNT_HEADER]: account },
        }),
        parseAs: "blob",
        throwOnError: false,
      });
      const contentType = response.headers.get("Content-Type");
      const disposition = response.headers.get("Content-Disposition");
      if (isFile(data) && isExpectedFile(format, contentType, disposition)) {
        saveFile(data, exportFileName(disposition, format));
        setOutcome({ kind: "saved" });
        return;
      }
      const refused = await refusedOutcome(
        response.status,
        error,
        format,
        account
      );
      if (refused) {
        setOutcome(refused);
        return;
      }
      if (response.status === 429) {
        setOutcome({
          kind: "limited",
          message: limitMessage(
            response.headers.get("Retry-After"),
            new Date()
          ),
        });
        return;
      }
      setOutcome({ kind: "failed", message: failureText(response.status) });
    } catch (caught) {
      reportError(caught, "account-export");
      setOutcome({ kind: "failed", message: FAILED });
    } finally {
      working.current = false;
      setBusy(null);
    }
  }

  return (
    <div className="max-w-xl space-y-5">
      {outcome.kind === "confirm" ? (
        <ConfirmItsYou
          hasPassword={outcome.proof.hasPassword}
          message={outcome.message}
          onAnswer={() => {
            checkOpen.current = false;
            setChecking(false);
          }}
          onCheck={() => {
            if (working.current || checkOpen.current) return false;
            checkOpen.current = true;
            setChecking(true);
            return true;
          }}
          onConfirmed={() => download(outcome.format, true)}
          twoStep={outcome.proof.twoStep}
        />
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row">
        <Button
          aria-disabled={busy !== null || checking}
          className={BUTTON_CLASS}
          onClick={() => void download("html")}
          type="button"
          variant="outline"
        >
          {busy === "html" ? "Making your file…" : "Readable page (HTML)"}
        </Button>
        <Button
          aria-disabled={busy !== null || checking}
          className={BUTTON_CLASS}
          onClick={() => void download("json")}
          type="button"
          variant="outline"
        >
          {busy === "json"
            ? "Making your file…"
            : "File for another service (JSON)"}
        </Button>
      </div>
      <p className="text-muted-foreground text-sm" role="status">
        {statusOf(outcome)}
      </p>
      {outcome.kind === "two-step" ? (
        <div className={`${noticeBoxClass} space-y-2`} role="alert">
          <p>{TWO_STEP[outcome.need].message}</p>
          {outcome.need === "authenticator" ? (
            <SignInAgainForm
              account={account}
              label="Sign in again with your code"
              returnTo="/your-data"
            />
          ) : (
            <Link className={textLinkClass} href="/security">
              {TWO_STEP.enrol.link}
            </Link>
          )}
        </div>
      ) : null}
      {outcome.kind === "failed" ? (
        <div className={errorBoxClass} role="alert">
          {outcome.message}
        </div>
      ) : null}
    </div>
  );
}
