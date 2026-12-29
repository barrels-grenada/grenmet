"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Fingerprint } from "lucide-react";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import type { LockAnswer } from "../lib/session-lock";
import { unlockWithPasskey, unlockWithPassword } from "../lib/session-lock";
import type { NavUserSignOut } from "./nav-user";

export interface UnlockFormProps {
  readonly account: string;
  readonly name: string;
  /** Every answer but a refusal, which is shown here. */
  readonly onAnswer: (answer: LockAnswer) => void;
  readonly passkey: boolean;
  readonly password: boolean;
  readonly signOut: NavUserSignOut;
}

/** Signs the locked person out here, so that somebody else can sign in. */
export function NotYouForm({
  name,
  signOut,
}: Pick<UnlockFormProps, "name" | "signOut">) {
  return (
    <form action={signOut.action} className="border-t pt-4" method="post">
      {Object.entries(signOut.fields ?? {}).map(([field, value]) => (
        <input key={field} name={field} type="hidden" value={value} />
      ))}
      <p className="text-muted-foreground text-sm wrap-anywhere">
        Not {name}? Signing out here closes this page, and typed work that is
        not saved can be lost.
      </p>
      <Button className="mt-2 min-h-11" type="submit" variant="outline">
        Sign out and sign in as yourself
      </Button>
    </form>
  );
}

/** Unlocks with one proof: the passkey first, the password as the other way. */
export function UnlockForm({
  account,
  name,
  onAnswer,
  passkey,
  password,
  signOut,
}: UnlockFormProps) {
  const field = useId();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [typed, setTyped] = useState("");

  const run = async (unlock: () => Promise<LockAnswer>) => {
    setBusy(true);
    setMessage("");
    const answer = await unlock();
    setBusy(false);
    setTyped("");
    if (answer.kind === "refused") {
      setMessage(answer.message);
    } else if (answer.kind === "unknown") {
      setMessage("We could not reach the server. Check the connection.");
    } else {
      onAnswer(answer);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (typed) run(() => unlockWithPassword(account, typed));
  };

  return (
    <div className="space-y-4">
      {passkey ? (
        <Button
          className="min-h-11 w-full"
          disabled={busy}
          onClick={() => run(() => unlockWithPasskey(account))}
          type="button"
        >
          <Fingerprint aria-hidden="true" />
          Unlock with your passkey
        </Button>
      ) : null}
      {password ? (
        // method="post": pressed before React runs, the password stays out of the address.
        <form className="space-y-2" method="post" onSubmit={submit}>
          <input
            autoComplete="username"
            hidden
            name="username"
            readOnly
            value={name}
          />
          <Label htmlFor={field}>
            {passkey ? "Or use your password" : "Your password"}
          </Label>
          <Input
            aria-describedby={message ? `${field}-message` : undefined}
            autoComplete="current-password"
            className="h-11"
            disabled={busy}
            id={field}
            name="password"
            onChange={(event) => setTyped(event.target.value)}
            type="password"
            value={typed}
          />
          <Button
            className="min-h-11 w-full"
            disabled={busy || !typed}
            type="submit"
            variant={passkey ? "outline" : "default"}
          >
            Unlock
          </Button>
        </form>
      ) : null}
      <p
        className="text-destructive text-sm empty:hidden"
        id={`${field}-message`}
        role="alert"
      >
        {message}
      </p>
      <NotYouForm name={name} signOut={signOut} />
    </div>
  );
}
