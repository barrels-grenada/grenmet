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
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { reportError } from "@/lib/report-error";
import { useOneChange } from "./one-change";
import {
  cmsNotChangedMessage,
  isStepUpRequired,
  notMadeMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

type CmsAccess = NonNullable<UserPublic["cms_access"]>;

const CHANGED_ELSEWHERE_MESSAGE =
  "CMS access changed elsewhere. Your change was cancelled.";
const NOT_CHECKED_MESSAGE =
  "The stored CMS access could not be checked, so nothing was changed. Try again.";

export function CmsAccessControl({
  user,
  open,
}: {
  user: UserPublic;
  open: boolean;
}) {
  const queryClient = useQueryClient();
  const updateUserMutation = useAuthUpdateUser();
  const actor = useSessionUser();
  const section = useRef<HTMLElement>(null);
  const stepUp = useStepUpRetry(section);
  // Null while there is nothing to edit here. A change that waits then ends.
  const editable = open && actor?.is_superuser && !user.is_superuser;
  const stored = editable ? (user.cms_access ?? "none") : null;
  // What the screen knows as stored: from the list, from a save, or read before one.
  const session = useRef({ open, stored });
  const listed = useRef(stored);
  const [cmsAccess, setCmsAccess] = useState<CmsAccess>(
    user.cms_access ?? "none"
  );
  const [cmsError, setCmsError] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (listed.current === stored) return;
    listed.current = stored;
    if (session.current.stored === stored) return;
    session.current = { open, stored };
    stepUp.cancel();
    if (!stored) {
      if (open && stepUp.waiting) {
        toast.info(cmsNotChangedMessage(user.username));
      }
      return;
    }
    setCmsAccess(stored);
    setCmsError(stepUp.waiting ? CHANGED_ELSEWHERE_MESSAGE : null);
  }, [open, stored, stepUp.cancel, stepUp.waiting, user.username]);
  // Closing the dialog can take this section away while its request is on the way.
  useLayoutEffect(
    () => () => {
      session.current = { open: false, stored: null };
    },
    []
  );

  // Locked while it saves or waits for its code: what is shown is what is sent.
  const { locked, start } = useOneChange();

  /** The change cannot go on: its value, its person or its screen is not the same. */
  function sayEnded() {
    const now = session.current;
    if (now.stored) setCmsError(CHANGED_ELSEWHERE_MESSAGE);
    else if (now.open) toast.info(cmsNotChangedMessage(user.username));
    else toast.info(notMadeMessage(user.username));
  }

  /** The access as it is stored now, or null when it cannot be read. */
  async function readStored(): Promise<CmsAccess | null> {
    try {
      const now = await authGetUserById({
        path: { user_id: user.id },
        throwOnError: true,
      }).unwrap();
      return now.cms_access ?? "none";
    } catch (error) {
      reportError(error, "cms-access-check");
      return null;
    }
  }

  /** Nothing was sent: somebody else changed the access, or it cannot be read. */
  function sayStored(now: CmsAccess | null) {
    if (!session.current.open) {
      const why = now
        ? "somebody else changed it meanwhile"
        : "what is stored could not be checked";
      toast.info(cmsNotChangedMessage(user.username, why));
    } else if (now) {
      session.current = { open, stored: now };
      setCmsAccess(now);
      setCmsError(CHANGED_ELSEWHERE_MESSAGE);
    } else {
      setCmsError(NOT_CHECKED_MESSAGE);
    }
  }

  /**
   * Somebody else can have taken the access away since the list was drawn, or while a
   * code was asked for. This change must not give it back.
   */
  async function isStillStored(known: CmsAccess | null): Promise<boolean> {
    const now = await readStored();
    if (now === known) return true;
    sayStored(now);
    if (now) {
      await queryClient.invalidateQueries({
        queryKey: authGetUsersQueryKey({}),
      });
    }
    return false;
  }

  async function saveCmsAccess(afterStepUp = false) {
    const started = session.current;
    setCmsError(null);
    if (!(await isStillStored(started.stored))) return;
    try {
      await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { cms_access: cmsAccess },
      });
      if (session.current === started) {
        session.current = { open, stored: cmsAccess };
      }
      await queryClient.invalidateQueries({
        queryKey: authGetUsersQueryKey({}),
      });
      await queryClient.invalidateQueries({
        queryKey: authGetOnboardingStatusQueryKey({
          path: { user_id: user.id },
        }),
      });
      toast.success("CMS access updated. The user must sign in to CMS again.");
    } catch (error) {
      if (isStepUpRequired(error)) {
        if (session.current !== started) sayEnded();
        else if (afterStepUp) setCmsError(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => saveCmsAccess(true));
        return;
      }
      reportError(error, "cms-access");
      setCmsError("Unable to update CMS access. Try again.");
    }
  }

  return (
    <>
      {actor?.is_superuser ? (
        <section
          aria-label="CMS access"
          className="flex flex-col gap-3"
          ref={section}
          tabIndex={-1}
        >
          {user.is_superuser ? (
            <p>System administrators have full CMS access.</p>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="cms-access">CMS access</FieldLabel>
                <NativeSelect
                  disabled={locked}
                  id="cms-access"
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
                  <option value="none">No access</option>
                  <option value="writer">Writer</option>
                  <option value="publisher">Publisher</option>
                </NativeSelect>
              </Field>
              <p className="text-muted-foreground text-sm">
                Writers create their own drafts for review. Publishers manage
                and publish all CMS content. This does not grant staff access.
              </p>
              {cmsError ? <p role="alert">{cmsError}</p> : null}
              {stepUp.prompt}
              <Button
                disabled={locked}
                onClick={() => start(() => saveCmsAccess())}
                type="button"
              >
                Save CMS access
              </Button>
            </>
          )}
        </section>
      ) : null}
    </>
  );
}
