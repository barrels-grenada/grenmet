"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { FormState } from "@barrelsgd/ui/lib/form-state";
import type { Ref } from "react";
import { useEffect, useRef, useState } from "react";
import {
  DATA_FORMATS,
  DATA_PARAMETERS,
  dataRequestSchema,
  INTENDED_USES,
} from "@/lib/data-request";
import { reportError } from "@/lib/report-error";
import { useHydrated } from "@/lib/use-hydrated";

function readForm(form: HTMLFormElement) {
  const data = new FormData(form);
  const text = (key: string) => String(data.get(key) ?? "");
  return {
    organisation: text("organisation"),
    purpose: text("purpose"),
    parameters: data.getAll("parameters").map(String),
    stations: text("stations"),
    periodStart: text("periodStart"),
    periodEnd: text("periodEnd"),
    dataFormat: text("dataFormat"),
    intendedUse: text("intendedUse"),
    consent: data.get("consent") === "on",
  };
}

function hasDraft(form: HTMLFormElement | null): boolean {
  if (!form) return false;
  const draft = readForm(form);
  return Boolean(
    draft.organisation ||
      draft.purpose ||
      draft.stations ||
      draft.periodStart ||
      draft.periodEnd ||
      draft.parameters.length ||
      draft.consent ||
      draft.dataFormat !== DATA_FORMATS[0].value ||
      draft.intendedUse !== INTENDED_USES[0].value
  );
}

interface AccountStatus {
  accountId?: string;
  email?: string;
  name?: string;
  signedIn?: boolean;
}

interface Account {
  email: string;
  id: string;
  name: string;
}

/** The sign-in step: a plain link, so it works before the page script runs. */
function SignInStep({ notFinished }: { notFinished: boolean }) {
  return (
    <div className="ui-note max-w-2xl space-y-3 border-l-4 px-4 py-4">
      <h3 className="text-gm-heading text-lg font-semibold">
        Sign in to request data
      </h3>
      {notFinished ? (
        <p className="text-body-base text-destructive font-medium" role="alert">
          The sign-in was not finished. Please try again.
        </p>
      ) : null}
      <p className="text-body-base text-gm-text-secondary">
        Data requests need a Barrels account, so we can reply to you and keep
        your requests together. Signing in takes a minute, and you come back to
        this form.
      </p>
      <Button asChild>
        <a href="/auth/start?returnTo=/climate/data-request">
          Sign in to request data
        </a>
      </Button>
    </div>
  );
}

/** Who the request is from, with the way out for the next person at the computer. */
function SignedInLine({
  account,
  hasRequest,
  onSignedOut,
}: {
  account: Account;
  hasRequest: () => boolean;
  onSignedOut: () => void;
}) {
  const [state, setState] = useState<
    "confirm" | "failed" | "idle" | "leaving" | "other"
  >("idle");

  async function signOut() {
    setState("leaving");
    try {
      const body = new FormData();
      body.set("account", account.id);
      const res = await fetch("/auth/logout", { body, method: "POST" });
      if (res.status === 409) {
        setState("other");
        return;
      }
      if (!res.ok) {
        throw new Error(`Sign-out answered ${res.status}`);
      }
      // This site had no sign-in left to end: auth's page says whether Barrels has one.
      const { check } = (await res.json()) as { check?: string };
      if (check) {
        window.location.assign(check);
        return;
      }
      onSignedOut();
    } catch (error) {
      reportError(error, "gms-data-request-sign-out");
      setState("failed");
    }
  }

  return (
    <div className="mb-5 max-w-2xl space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="text-body-base text-gm-text-secondary min-w-0 break-words">
          Signed in as {account.name}
        </p>
        <Button
          className="min-h-11"
          disabled={state === "leaving"}
          onClick={() => {
            if (hasRequest()) setState("confirm");
            else void signOut();
          }}
          type="button"
          variant="outline"
        >
          {state === "leaving" ? "Signing out…" : "Sign out"}
        </Button>
      </div>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setState("idle");
        }}
        open={state === "confirm"}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            Sign out and lose what you entered?
          </AlertDialogTitle>
          <AlertDialogFooter>
            <AlertDialogCancel size="touch">Keep writing</AlertDialogCancel>
            <AlertDialogAction onClick={signOut} size="touch">
              Sign out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {state === "failed" ? (
        <p className="text-body-base text-destructive font-medium" role="alert">
          You may still be signed in. Please try to sign out again.
        </p>
      ) : null}
      {state === "other" ? (
        <p className="text-body-base text-destructive font-medium" role="alert">
          Nobody was signed out: another account is signed in here now. Reload
          the page to see whose.
        </p>
      ) : null}
    </div>
  );
}

/** Reads who is signed in from `/auth/me` (the page itself stays static). */
export function DataRequestForm() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const [notFinished, setNotFinished] = useState(false);

  useEffect(() => {
    let live = true;
    // A failed hand-off from the sign-in site lands here with this mark.
    setNotFinished(
      new URLSearchParams(window.location.search).get("sign_in") === "expired"
    );
    fetch("/auth/me", { cache: "no-store" })
      .then((res): Promise<AccountStatus | null> | null =>
        res.ok ? (res.json() as Promise<AccountStatus>) : null
      )
      .then((body: AccountStatus | null) => {
        if (!live) {
          return;
        }
        setAccount(
          body?.signedIn && body.email
            ? {
                email: body.email,
                id: body.accountId ?? "",
                name: body.name || body.email,
              }
            : null
        );
      })
      .catch((error: unknown) => {
        reportError(error, "gms-data-request-account");
        if (live) {
          setAccount(null);
        }
      });
    return () => {
      live = false;
    };
  }, []);

  if (!account) {
    return <SignInStep notFinished={notFinished} />;
  }
  return (
    <>
      <SignedInLine
        account={account}
        hasRequest={() => hasDraft(formRef.current)}
        onSignedOut={() => {
          setNotFinished(false);
          setAccount(null);
        }}
      />
      <DataRequestFields account={account} formRef={formRef} />
    </>
  );
}

function DataRequestFields({
  account,
  formRef,
}: {
  account: Account;
  formRef: Ref<HTMLFormElement>;
}) {
  const hydrated = useHydrated();
  const [state, setState] = useState<FormState>({ status: "idle" });
  const [signedOut, setSignedOut] = useState(false);
  const messageRef = useRef<HTMLParagraphElement>(null);

  // Move focus to the message so screen-reader and keyboard users land on it. The long
  // form goes away after a send, so on a phone the thanks would be above the screen. An
  // effect runs once the message is on the page; an animation frame can come before it.
  useEffect(() => {
    if (state.status === "error" || state.status === "success") {
      messageRef.current?.focus();
    }
  }, [state]);

  function fail(message: string) {
    setState({ status: "error", message });
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setSignedOut(false);
    const parsed = dataRequestSchema.safeParse(readForm(form));
    if (!parsed.success) {
      fail(parsed.error.issues[0]?.message ?? "Please check the form.");
      return;
    }
    setState({ status: "submitting" });
    try {
      const res = await fetch("/api/data-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...parsed.data, account: account.id }),
      });
      if (res.status === 401) {
        // Leaving the page would lose what they wrote, so the sign-in opens beside it.
        // The server refuses the request when another account comes back.
        setSignedOut(true);
        fail(
          "Nothing was sent, because you are signed out. What you wrote is still here. Sign in with the same account in a new tab, then come back to this tab and send again."
        );
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        fail(body.error ?? "Something went wrong. Please try again.");
        return;
      }
      form.reset();
      setState({ status: "success" });
    } catch (error) {
      reportError(error, "gms-data-request");
      fail("Could not reach the server. Please try again.");
    }
  }

  if (state.status === "success") {
    return (
      <p
        className="ui-note text-body-base text-gm-heading scroll-mt-32 border-l-4 px-4 py-3"
        ref={messageRef}
        role="status"
        tabIndex={-1}
      >
        Thank you. We have received your request and sent a confirmation to your
        email address. We will reply by email.
      </p>
    );
  }

  return (
    <form
      aria-describedby={
        state.status === "error" ? "data-request-error" : undefined
      }
      className="max-w-2xl space-y-5"
      noValidate
      onSubmit={handleSubmit}
      ref={formRef}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="dr-name">Name</Label>
          <Input
            autoComplete="name"
            id="dr-name"
            name="name"
            readOnly
            type="text"
            value={account.name}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="dr-email">Email</Label>
          <Input
            autoComplete="email"
            id="dr-email"
            inputMode="email"
            name="email"
            readOnly
            type="email"
            value={account.email}
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="dr-organisation">Organisation</Label>
        <Input
          autoComplete="organization"
          id="dr-organisation"
          name="organisation"
          required
          type="text"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="dr-intended-use">Intended use</Label>
        <NativeSelect
          className="w-full"
          id="dr-intended-use"
          name="intendedUse"
          required
        >
          {INTENDED_USES.map((use) => (
            <NativeSelectOption key={use.value} value={use.value}>
              {use.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="dr-purpose">Purpose of the request</Label>
        <Textarea
          aria-describedby="dr-purpose-hint"
          id="dr-purpose"
          maxLength={2000}
          name="purpose"
          required
          rows={4}
        />
        <p className="text-body-sm text-gm-text-secondary" id="dr-purpose-hint">
          What the data is for. This helps us supply the most suitable series.
        </p>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Elements needed</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DATA_PARAMETERS.map((item) => (
            <label
              className="text-body-base flex min-h-11 items-center gap-3"
              key={item.value}
            >
              <input
                className="accent-primary size-5"
                name="parameters"
                type="checkbox"
                value={item.value}
              />
              {item.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-2">
        <Label htmlFor="dr-stations">Stations or area</Label>
        <Input
          aria-describedby="dr-stations-hint"
          id="dr-stations"
          name="stations"
          required
          type="text"
        />
        <p
          className="text-body-sm text-gm-text-secondary"
          id="dr-stations-hint"
        >
          Name the station or area, and say if a nearby station would do.
        </p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="dr-period-start">Period start</Label>
          <Input id="dr-period-start" name="periodStart" required type="date" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="dr-period-end">Period end</Label>
          <Input id="dr-period-end" name="periodEnd" required type="date" />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="dr-format">Format</Label>
        <NativeSelect
          className="w-full"
          id="dr-format"
          name="dataFormat"
          required
        >
          {DATA_FORMATS.map((format) => (
            <NativeSelectOption key={format.value} value={format.value}>
              {format.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <label className="text-body-base flex items-start gap-3">
        <input
          className="accent-primary mt-1 size-5 shrink-0"
          name="consent"
          required
          type="checkbox"
        />
        <span>
          I agree to the conditions of use above, to acknowledge the Grenada
          Meteorological Service in any publication, and to being contacted by
          email about this request.
        </span>
      </label>
      <Button
        disabled={!hydrated || state.status === "submitting"}
        type="submit"
      >
        {state.status === "submitting" ? "Sending…" : "Send request"}
      </Button>
      <noscript>
        <p className="text-body-sm text-gm-text-secondary">
          This form needs JavaScript. Turn it on in your browser, or contact us
          another way.
        </p>
      </noscript>
      {state.status === "error" && (
        <p
          className="text-body-base text-destructive font-medium"
          id="data-request-error"
          ref={messageRef}
          role="alert"
          tabIndex={-1}
        >
          {state.message}
        </p>
      )}
      {signedOut ? (
        <Button asChild variant="outline">
          <a
            href="/auth/start?returnTo=/climate/data-request"
            rel="noopener"
            target="_blank"
          >
            Sign in (opens a new tab)
          </a>
        </Button>
      ) : null}
    </form>
  );
}
