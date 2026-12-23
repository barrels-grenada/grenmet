"use client";

import type { UserPublic } from "@barrelsgd/api-client";
import {
  authGetRoleAssignmentsQueryKey,
  authGetUsersQueryKey,
  useAuthUpdateUser,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@barrelsgd/ui/components/ui/dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { toast } from "sonner";

import { reportError } from "@/lib/report-error";
import {
  describeSuperuserFailure,
  isStepUpRequired,
  notKnownMessage,
  notMadeMessage,
  REACTIVATE_STEP_UP_MESSAGE,
} from "./superuser-action-error";
import { rememberUser } from "./use-all-pages";
import { useStepUpRetry } from "./use-step-up-retry";

export function UserRowActions({
  onManage,
  row,
}: {
  onManage?: (user: UserPublic) => void;
  row: { user: UserPublic; name: string };
}) {
  const actor = useSessionUser();
  const { user, name } = row;
  const queryClient = useQueryClient();
  const updateUserMutation = useAuthUpdateUser();
  const stepUp = useStepUpRetry();

  /** The account decides which roles count, so the Role column is read again too. */
  async function readAgain() {
    await queryClient.invalidateQueries({
      queryKey: authGetUsersQueryKey({}),
    });
    await queryClient.invalidateQueries({
      queryKey: authGetRoleAssignmentsQueryKey({}),
    });
  }

  async function toggleActive(afterStepUp = false) {
    const done = user.is_active ? "deactivated" : "reactivated";
    try {
      const changed = await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { is_active: !user.is_active },
      });
      rememberUser(queryClient, changed);
    } catch (error) {
      if (isStepUpRequired(error)) {
        // First refusal: ask for the code here and retry once. A second refusal
        // after a good code is the console-only case (#3453).
        if (afterStepUp) {
          toast.error(REACTIVATE_STEP_UP_MESSAGE);
        } else {
          stepUp.ask(() => toggleActive(true), {
            notMade: notMadeMessage(user.username),
          });
        }
        return;
      }
      const failure = describeSuperuserFailure(error);
      if (failure.unexpected) {
        reportError(error, "user-row-actions");
        toast.error(
          notKnownMessage(`${user.username} was ${done}`, "the account")
        );
      } else toast.error(`${user.username}: ${failure.message}`);
      await readAgain();
      return;
    }
    await readAgain();
    toast.success(`${user.username} ${done}`);
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`Open actions for ${name}`}
              className="text-muted-foreground hover:bg-muted/50 size-8 rounded-md"
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => onManage?.(user)}>
              Manage roles &amp; access
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {actor?.is_superuser && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  disabled={updateUserMutation.isPending}
                  onClick={() => toggleActive()}
                  variant={user.is_active ? "destructive" : "default"}
                >
                  {user.is_active ? "Deactivate user" : "Reactivate account"}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        onOpenChange={(next) => {
          if (!next) stepUp.dismiss();
        }}
        open={stepUp.waiting}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Confirm it&apos;s you</DialogTitle>
            <DialogDescription>
              Changing who can sign in needs a fresh authenticator code.
            </DialogDescription>
          </DialogHeader>
          {stepUp.prompt}
        </DialogContent>
      </Dialog>
    </>
  );
}
