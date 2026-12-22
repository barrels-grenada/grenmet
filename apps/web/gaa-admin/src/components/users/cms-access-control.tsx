"use client";
import type { UserPublic } from "@barrelsgd/api-client";
import {
  authGetOnboardingStatusQueryKey,
  authGetUsersQueryKey,
  useAuthUpdateUser,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Field, FieldLabel } from "@barrelsgd/ui/components/ui/field";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { reportError } from "@/lib/report-error";
import {
  isStepUpRequired,
  STEP_UP_AGAIN_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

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
  const stepUp = useStepUpRetry();
  const [cmsAccess, setCmsAccess] = useState<
    NonNullable<UserPublic["cms_access"]>
  >(user.cms_access ?? "none");
  const [cmsError, setCmsError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setCmsAccess(user.cms_access ?? "none");
      setCmsError(null);
    }
  }, [open, user.cms_access]);

  // Locked while it saves or waits for its code: what is shown is what is sent.
  const locked = updateUserMutation.isPending || stepUp.waiting;

  async function saveCmsAccess(afterStepUp = false) {
    setCmsError(null);
    try {
      await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { cms_access: cmsAccess },
      });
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
        if (afterStepUp) setCmsError(STEP_UP_AGAIN_MESSAGE);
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
        <section aria-label="CMS access" className="flex flex-col gap-3">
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
                onClick={() => saveCmsAccess()}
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
