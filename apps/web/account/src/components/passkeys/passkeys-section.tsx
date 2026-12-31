"use client";

import type { PasskeyPublic } from "@barrelsgd/api-client";
import {
  useAuthRemovePasskey,
  useAuthRenamePasskey,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { notSentMessage } from "@barrelsgd/ui/lib/not-sent";
import { QueryClientProvider } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { usePageClient } from "@/components/page-account";
import { SignInAgainForm } from "@/components/sign-in-again-form";
import { accountChangedMessage } from "@/lib/page-account";
import { needsFreshSignIn, passkeyDate, passkeyKind } from "@/lib/passkeys";
import { createPanelQueryClient } from "@/lib/query-client";

const outlineLink =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-3 font-medium text-foreground text-sm transition hover:bg-muted md:min-h-0 md:py-1.5";

interface Notice {
  readonly text: string;
  readonly tone: "error" | "success";
}

function PasskeyRow({
  onChanged,
  onNotice,
  onSignInAgain,
  passkey,
}: {
  readonly onChanged: (next: PasskeyPublic | null) => void;
  readonly onNotice: (notice: Notice | null) => void;
  readonly onSignInAgain: () => void;
  readonly passkey: PasskeyPublic;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "remove">("view");
  const [nickname, setNickname] = useState(passkey.nickname);
  const inputId = useId();
  const client = usePageClient();
  const rename = useAuthRenamePasskey({ client: { client } });
  const remove = useAuthRemovePasskey({ client: { client } });
  const busy = rename.isPending || remove.isPending;

  async function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = nickname.trim();
    if (next === "" || next.length > 60) {
      onNotice({
        tone: "error",
        text: "Give the passkey a name of 1 to 60 characters.",
      });
      return;
    }
    onNotice(null);
    try {
      const saved = await rename.mutateAsync({
        path: { passkey_id: passkey.id },
        body: { nickname: next },
      });
      onChanged(saved);
      setMode("view");
      onNotice({ tone: "success", text: `Renamed to "${saved.nickname}".` });
    } catch (error) {
      onNotice({
        tone: "error",
        text:
          accountChangedMessage(error) ??
          notSentMessage(error) ??
          "The passkey could not be renamed. Try again.",
      });
    }
  }

  async function confirmRemove() {
    onNotice(null);
    try {
      await remove.mutateAsync({ path: { passkey_id: passkey.id } });
      onChanged(null);
      onNotice({
        tone: "success",
        text: "Passkey removed. You can still sign in with an email code.",
      });
    } catch (error) {
      if (needsFreshSignIn(error)) {
        onSignInAgain();
        setMode("view");
        return;
      }
      setMode("view");
      onNotice({
        tone: "error",
        text:
          accountChangedMessage(error) ??
          notSentMessage(error) ??
          "The passkey could not be removed. Try again.",
      });
    }
  }

  return (
    <li className="space-y-3 py-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h3 className="text-foreground text-sm font-medium">
            {passkey.nickname}
          </h3>
          <p className="text-muted-foreground text-sm">
            {passkeyKind(passkey)}. Added {passkeyDate(passkey.created_at)}.
            Last used {passkeyDate(passkey.last_used_at)}.
          </p>
          {passkey.disabled ? (
            <p className="text-destructive text-sm">
              This passkey cannot sign in any more. Remove it.
            </p>
          ) : null}
        </div>
        {mode === "view" ? (
          <div className="flex shrink-0 gap-2">
            <Button
              aria-label={`Rename passkey ${passkey.nickname}`}
              className="min-h-11 md:min-h-0"
              disabled={busy}
              onClick={() => setMode("rename")}
              type="button"
              variant="outline"
            >
              Rename
            </Button>
            <Button
              aria-label={`Remove passkey ${passkey.nickname}`}
              className="min-h-11 md:min-h-0"
              disabled={busy}
              onClick={() => setMode("remove")}
              type="button"
              variant="outline"
            >
              Remove
            </Button>
          </div>
        ) : null}
      </div>

      {mode === "rename" ? (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={submitRename}
        >
          <div className="space-y-1">
            <label
              className="text-foreground text-sm font-medium"
              htmlFor={inputId}
            >
              Passkey name
            </label>
            <Input
              className="max-w-sm"
              id={inputId}
              maxLength={60}
              onChange={(event) => setNickname(event.target.value)}
              value={nickname}
            />
          </div>
          <Button className="min-h-11 md:min-h-0" disabled={busy} type="submit">
            Save name
          </Button>
          <Button
            className="min-h-11 md:min-h-0"
            disabled={busy}
            onClick={() => {
              setNickname(passkey.nickname);
              setMode("view");
            }}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </form>
      ) : null}

      {mode === "remove" ? (
        <fieldset className="space-y-2">
          <legend className="sr-only">Confirm removal</legend>
          <p className="text-sm">
            Remove &ldquo;{passkey.nickname}&rdquo;? You can still sign in with
            an email code.
          </p>
          <div className="flex gap-2">
            <Button
              className="min-h-11 md:min-h-0"
              disabled={busy}
              onClick={confirmRemove}
              type="button"
              variant="destructive"
            >
              Yes, remove it
            </Button>
            <Button
              className="min-h-11 md:min-h-0"
              disabled={busy}
              onClick={() => setMode("view")}
              type="button"
              variant="outline"
            >
              Keep it
            </Button>
          </div>
        </fieldset>
      ) : null}
    </li>
  );
}

function PasskeysList({
  account,
  addUrl,
  initial,
}: {
  /** The account this page was drawn for. */
  readonly account: string;
  readonly addUrl: string;
  readonly initial: PasskeyPublic[];
}) {
  const [passkeys, setPasskeys] = useState(initial);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [signInAgain, setSignInAgain] = useState(false);

  function changed(id: string, next: PasskeyPublic | null) {
    setPasskeys((current) =>
      next === null
        ? current.filter((item) => item.id !== id)
        : current.map((item) => (item.id === id ? next : item))
    );
  }

  return (
    <div className="space-y-4">
      {passkeys.length === 0 ? (
        <div className="space-y-3 py-5">
          <p className="text-foreground text-sm">
            Sign in faster with Face ID or fingerprint.
          </p>
          <a className={outlineLink} href={addUrl}>
            Add a passkey
          </a>
        </div>
      ) : (
        <>
          <ul className="divide-border divide-y">
            {passkeys.map((passkey) => (
              <PasskeyRow
                key={passkey.id}
                onChanged={(next) => changed(passkey.id, next)}
                onNotice={setNotice}
                onSignInAgain={() => setSignInAgain(true)}
                passkey={passkey}
              />
            ))}
          </ul>
          <a className={outlineLink} href={addUrl}>
            Add a passkey
          </a>
        </>
      )}

      {signInAgain ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm">
            To change passkeys, sign in again first. Signing in again signs you
            out on every device, then brings you back here.
          </p>
          <SignInAgainForm
            account={account}
            label="Sign in again"
            returnTo="/security"
          />
        </div>
      ) : null}

      {notice ? (
        <p
          className={
            notice.tone === "error" ? "text-destructive text-sm" : "text-sm"
          }
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}

/** The panel owns its client cache: only mutations use it. */
export function PasskeysSection(props: {
  /** The account this page was drawn for. */
  readonly account: string;
  readonly addUrl: string;
  readonly initial: PasskeyPublic[];
}) {
  const [client] = useState(createPanelQueryClient);
  return (
    <QueryClientProvider client={client}>
      <PasskeysList {...props} />
    </QueryClientProvider>
  );
}
