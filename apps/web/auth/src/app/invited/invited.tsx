"use client";

import type { StaffInvitationPublic } from "@barrelsgd/api-client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AuthColumns, AuthHeading } from "@/components/auth-columns";
import { EmailCodeForm } from "@/components/EmailCodeForm";
import {
  primaryButtonClass,
  quietActionClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { INVITED_START, STAFF_STEPS } from "@/lib/invited";
import { signInPath } from "@/lib/sign-in-links";
import type { InvitationRead } from "./actions";
import { readInvitationAction } from "./actions";

/** "Marlon Pierre added you as Shift supervisor, Front desk." without the parts nobody filled in. */
function addedLine(invitation: StaffInvitationPublic): string {
  const who = invitation.invited_by ?? "An administrator";
  const place = invitation.department_name;
  if (invitation.job) {
    return `${who} added you as ${invitation.job}${place ? `, ${place}` : ""}.`;
  }
  return `${who} added you${place ? ` to ${place}` : ""}.`;
}

/** What the employer sees and what stays the person's own, before they go on. */
function WhatTheySee({ organisation }: { organisation: string }) {
  return (
    <section
      aria-labelledby="they-see"
      className="border-border bg-muted/50 space-y-3 rounded-2xl border p-5"
    >
      <h2
        className="text-foreground text-body font-bold wrap-anywhere"
        id="they-see"
      >
        {organisation} will see
      </h2>
      <ul className="text-body marker:text-info list-disc space-y-1 pl-5">
        <li>Your name, email and photo</li>
        <li>What you do in the apps you use for them</li>
      </ul>
      <p className="text-muted-foreground text-body">
        They will not see your other Barrels apps or your password.
      </p>
    </section>
  );
}

function OtherAddress({ invitation }: { invitation: StaffInvitationPublic }) {
  return (
    <details className="text-center">
      <summary
        className={`${quietActionClass} w-full cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      >
        Use another address
      </summary>
      <p className="text-muted-foreground text-body text-pretty">
        This invitation is for{" "}
        <span className="wrap-anywhere">{invitation.email}</span>. To use
        another address, ask{" "}
        {invitation.invited_by ?? "the person who added you"} to add that one.
      </p>
    </details>
  );
}

function Ended() {
  return (
    <AuthColumns
      intro={
        <AuthHeading title="This invitation has ended">
          You can still sign in with the email address it was sent to. If your
          work is not there, ask the person who added you.
        </AuthHeading>
      }
    >
      <Link
        className={primaryButtonClass}
        href={signInPath("/", { ask: true, returnTo: INVITED_START })}
      >
        Sign in
      </Link>
    </AuthColumns>
  );
}

/** Opened again without the link: the invitation may well be good still. */
function NoLink() {
  return (
    <AuthColumns
      intro={
        <AuthHeading title="Open the link in your email again">
          This page needs the link of your invitation. If you signed in already,
          you do not need it any more.
        </AuthHeading>
      }
    >
      <Link
        className={primaryButtonClass}
        href={signInPath("/", { ask: true, returnTo: INVITED_START })}
      >
        Sign in
      </Link>
    </AuthColumns>
  );
}

function Unavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <AuthColumns
      intro={
        <AuthHeading title="We could not open your invitation">
          It is still good. Check your connection and try again.
        </AuthHeading>
      }
    >
      <button className={primaryButtonClass} onClick={onRetry} type="button">
        Try again
      </button>
      <Link
        className={secondaryButtonClass}
        href={signInPath("/", { ask: true, returnTo: INVITED_START })}
      >
        Sign in without it
      </Link>
    </AuthColumns>
  );
}

const KEPT_TOKEN = "staff-invitation";

function isReload(): boolean {
  const [entry] = window.performance.getEntriesByType("navigation");
  return (entry as PerformanceNavigationTiming | undefined)?.type === "reload";
}

/**
 * The token of the link, or after a reload the one kept in this tab. Whoever opens the
 * page again later in the same tab, without a link, does not see this person's
 * invitation.
 */
function openedToken(): string {
  const given = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (given) return given;
  try {
    return (isReload() && window.sessionStorage.getItem(KEPT_TOKEN)) || "";
  } catch {
    return "";
  }
}

/** Keeps the token for a reload. False where the browser refuses storage. */
function keepToken(token: string): boolean {
  try {
    window.sessionStorage.setItem(KEPT_TOKEN, token);
    return true;
  } catch {
    return false;
  }
}

function forgetToken() {
  try {
    window.sessionStorage.removeItem(KEPT_TOKEN);
  } catch {
    // Storage is refused, so nothing was kept.
  }
}

/** Reads the invitation that this page was opened with. */
function readInvitation(token: string): Promise<InvitationRead> {
  return readInvitationAction(token).catch(
    (): InvitationRead => ({ status: "unavailable" })
  );
}

/**
 * Steps 1 and 2 of 4 for a new member of staff: who invited them and what that
 * means, then the emailed code. A reload shows the same page (`openedToken`); the token
 * signs nobody in (`staff_invitation.py`).
 */
export function Invited() {
  // Read once: React may run the effect again, after the token left the address.
  const opened = useRef<string | null>(null);
  const [kept, setKept] = useState(false);
  const [read, setRead] = useState<InvitationRead | "no-link" | null>(null);

  useEffect(() => {
    let current = true;
    opened.current ??= openedToken();
    const token = opened.current;
    if (!token) {
      forgetToken();
      setRead("no-link");
      return;
    }
    setKept(keepToken(token));
    readInvitation(token).then((result) => {
      if (current) setRead(result);
    });
    return () => {
      current = false;
      forgetToken();
    };
  }, []);

  // The clean address must reach the router too, or its next update writes the token
  // back. The router listens to `replaceState` only from its own first effect, which
  // runs after this page's, and only to a state that is not its own: so a render
  // later, and with null. Without storage it stays, so that a reload still works.
  useEffect(() => {
    const { hash, pathname, search } = window.location;
    if (kept && hash) window.history.replaceState(null, "", pathname + search);
  }, [kept]);

  if (read === null) {
    return (
      <p className="text-muted-foreground text-body-base" role="status">
        Opening your invitation…
      </p>
    );
  }
  if (read === "no-link") return <NoLink />;
  if (read.status === "ended") return <Ended />;
  if (read.status === "unavailable") {
    return (
      <Unavailable
        onRetry={() => {
          setRead(null);
          readInvitation(opened.current ?? "").then(setRead);
        }}
      />
    );
  }

  const { invitation } = read;
  return (
    <EmailCodeForm
      askWhenSignedIn
      before={<WhatTheySee organisation={invitation.organisation_name} />}
      intro={
        <AuthHeading title={`${invitation.organisation_name} invited you`}>
          {addedLine(invitation)}
        </AuthHeading>
      }
      invitedEmail={invitation.email}
      options={<OtherAddress invitation={invitation} />}
      returnTo={INVITED_START}
      steps={STAFF_STEPS}
    />
  );
}
