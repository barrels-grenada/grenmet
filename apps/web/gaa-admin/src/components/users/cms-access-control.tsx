"use client";
import type { UserPublic } from "@barrelsgd/api-client";
import {
  authGetOnboardingStatusQueryKey,
  authGetUserById,
  authGetUsersQueryKey,
  useAuthUpdateUser,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Field, FieldLabel } from "@barrelsgd/ui/components/ui/field";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { NotSentError } from "@barrelsgd/ui/lib/not-sent";
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { invalidateKeys } from "@/lib/hr-invalidation";
import { reportError } from "@/lib/report-error";
import { useOneChange } from "./one-change";
import {
  accessNotChangedMessage,
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  notMadeMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "./superuser-action-error";
import { rememberUser } from "./use-all-pages";
import { useStepUpRetry } from "./use-step-up-retry";

type CmsAccess = NonNullable<UserPublic["cms_access"]>;

const ACCESS_NAMES: Record<CmsAccess, string> = {
  none: "No access",
  writer: "Writer",
  publisher: "Publisher",
};

/** Each office has a grant of its own in the one CMS; neither gives the other's. */
const OFFICES = {
  weather: {
    field: "cms_access",
    id: "cms-access",
    name: "CMS access",
    help: "Writers create their own drafts for review. Publishers manage and publish all weather content. This does not grant staff access.",
  },
  signal: {
    field: "cms_signal_access",
    id: "cms-signal-access",
    name: "Signal access",
    help: "For Grenada Signal's stories in the CMS, apart from the weather content. Writers create their own drafts for review. Publishers publish and take down.",
  },
} as const;

/** Why a change was not sent, when its field was closed before that. */
function whyNotSent(now: CmsAccess | null, known: CmsAccess | null): string {
  if (now === null) return "what is stored could not be checked";
  return now === known
    ? "the dialog was closed before it was sent"
    : "somebody else changed it meanwhile";
}

export function CmsAccessControl({
  office = "weather",
  user,
  open,
}: {
  office?: keyof typeof OFFICES;
  user: UserPublic;
  open: boolean;
}) {
  const { field, help, id, name } = OFFICES[office];
  const changedElsewhere = `${name} changed elsewhere. Your change was cancelled.`;
  const notChanged = (why?: string) =>
    accessNotChangedMessage(name, user.username, why);
  const queryClient = useQueryClient();
  const updateUserMutation = useAuthUpdateUser();
  const actor = useSessionUser();
  const section = useRef<HTMLElement>(null);
  const stepUp = useStepUpRetry(section);
  // Null while there is nothing to edit here. A change that waits then ends.
  const editable = open && actor?.is_superuser && !user.is_superuser;
  const stored = editable ? (user[field] ?? "none") : null;
  // What the screen knows as stored: from the list, from a save, or read before one.
  const session = useRef({ open, stored });
  const listed = useRef(stored);
  const [cmsAccess, setCmsAccess] = useState<CmsAccess>(user[field] ?? "none");
  const [cmsError, setCmsError] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (listed.current === stored) return;
    listed.current = stored;
    if (session.current.stored === stored) return;
    session.current = { open, stored };
    stepUp.cancel();
    if (!stored) {
      if (stepUp.waiting)
        toast.info(
          open
            ? accessNotChangedMessage(name, user.username)
            : notMadeMessage(user.username)
        );
      return;
    }
    setCmsAccess(stored);
    setCmsError(stepUp.waiting ? changedElsewhere : null);
  }, [
    changedElsewhere,
    name,
    open,
    stored,
    stepUp.cancel,
    stepUp.waiting,
    user.username,
  ]);
  // Locked while it saves or waits for its code: what is shown is what is sent.
  const { locked, start } = useOneChange();

  // Closing the dialog takes this section away, also while a request is on its way.
  const isClosed = () => stepUp.isGone() || !session.current.open;

  /** The change cannot go on: its value, its person or its screen is not the same. */
  function sayEnded() {
    if (isClosed()) toast.info(notMadeMessage(user.username));
    else if (session.current.stored) setCmsError(changedElsewhere);
    else toast.info(notChanged());
  }

  /** The person as stored now, or null when that cannot be read. */
  async function readPerson(): Promise<UserPublic | null> {
    try {
      return await authGetUserById({
        path: { user_id: user.id },
        throwOnError: true,
      }).unwrap();
    } catch (error) {
      reportError(error, "cms-access-check");
      return null;
    }
  }

  /**
   * Whether what is stored is still what this change was made on. Somebody else can have
   * taken the access away since the list was drawn, while a code was asked for, or during
   * this look, when the list brings it first. The change must not give it back. When the
   * dialog closes during the look, the list has nobody to tell: then nothing is sent.
   */
  async function isStillStored(started: typeof session.current) {
    const person = await readPerson();
    const now = person ? (person[field] ?? "none") : null;
    if (isClosed()) {
      const why = whyNotSent(now, started.stored);
      toast.info(notChanged(why));
    } else if (person === null || now === null) {
      setCmsError(
        `The stored ${name} could not be checked, so nothing was changed. Try again.`
      );
      return false;
    } else if (session.current !== started) sayEnded();
    else if (person.is_superuser) {
      toast.info(notChanged());
    } else if (now === started.stored) return true;
    else {
      session.current = { open, stored: now };
      setCmsAccess(now);
      setCmsError(changedElsewhere);
    }
    await queryClient.invalidateQueries({
      queryKey: authGetUsersQueryKey({}),
    });
    return false;
  }

  const readAgain = () =>
    invalidateKeys(queryClient, [
      authGetUsersQueryKey({}),
      authGetOnboardingStatusQueryKey({ path: { user_id: user.id } }),
    ]);

  /** The change is stored after all, and only its answer was lost. */
  const wasMade = (person: UserPublic, before: CmsAccess | null) =>
    // A value that was stored before says nothing about this change.
    cmsAccess !== before && (person[field] ?? "none") === cmsAccess;

  /** `person` is what is stored after an answer was lost, when that could be read. */
  async function sayFailed(error: unknown, person: UserPublic | null) {
    const refused = isRefusal(error);
    const text = refused
      ? notChanged(
          error instanceof NotSentError
            ? "you are offline"
            : "the server refused it"
        )
      : notKnownMessage(
          `the ${name} of ${user.username} was changed`,
          "the account",
          person ? ACCESS_NAMES[person[field] ?? "none"] : undefined
        );
    if (isClosed()) toast.error(text);
    else setCmsError(text);
    if (!refused) await readAgain();
  }

  /** What was asked for is stored: the screen and the list take it over. */
  async function finish(
    started: typeof session.current,
    changed: UserPublic,
    remember: ReturnType<typeof rememberUser>
  ) {
    if (session.current === started) {
      session.current = { open, stored: cmsAccess };
    }
    remember(changed, field);
    await readAgain();
    toast.success(
      `${name} of ${user.username} updated. They must sign in to the CMS again.`
    );
  }

  /** The save failed. Unless it was refused, what is stored tells whether it was made. */
  async function settle(
    error: unknown,
    started: typeof session.current,
    remember: ReturnType<typeof rememberUser>
  ) {
    const person = isRefusal(error) ? null : await readPerson();
    if (person && wasMade(person, started.stored))
      await finish(started, person, remember);
    else await sayFailed(error, person);
  }

  async function saveCmsAccess(afterStepUp = false) {
    const started = session.current;
    setCmsError(null);
    if (!(await isStillStored(started))) return;
    const remember = rememberUser(queryClient);
    try {
      const changed = await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { [field]: cmsAccess },
      });
      await finish(started, changed, remember);
    } catch (error) {
      if (isStepUpRequired(error)) {
        if (isClosed() || session.current !== started) sayEnded();
        else if (afterStepUp) setCmsError(STEP_UP_AGAIN_MESSAGE);
        else {
          stepUp.ask(() => saveCmsAccess(true), {
            notMade: notMadeMessage(user.username),
          });
        }
        return;
      }
      reportError(error, "cms-access");
      await settle(error, started, remember);
    }
  }

  return (
    <>
      {actor?.is_superuser ? (
        <section
          aria-label={name}
          className="flex flex-col gap-3"
          ref={section}
          tabIndex={-1}
        >
          {user.is_superuser ? (
            <p>System administrators have full {name}.</p>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor={id}>{name}</FieldLabel>
                <NativeSelect
                  disabled={locked}
                  id={id}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (
                      value === "none" ||
                      value === "writer" ||
                      value === "publisher"
                    )
                      setCmsAccess(value);
                  }}
                  value={cmsAccess}
                >
                  {Object.entries(ACCESS_NAMES).map(([value, name]) => (
                    <option key={value} value={value}>
                      {name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <p className="text-muted-foreground text-sm">{help}</p>
              {cmsError ? <p role="alert">{cmsError}</p> : null}
              {stepUp.prompt}
              <Button
                disabled={locked}
                onClick={() => start(() => saveCmsAccess())}
                type="button"
              >
                Save {name}
              </Button>
            </>
          )}
        </section>
      ) : null}
    </>
  );
}
