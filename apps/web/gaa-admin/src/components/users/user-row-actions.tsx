"use client";

import type { RolePublic, UserPublic } from "@barrelsgd/api-client";
import { authGetUsersQueryKey, useAuthUpdateUser } from "@barrelsgd/api-client";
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
import { useState } from "react";
import { toast } from "sonner";

import { reportError } from "@/lib/report-error";
import { ManageUserDialog } from "./manage-user-dialog";
import {
  describeSuperuserFailure,
  isStepUpRequired,
  REACTIVATE_STEP_UP_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

export function UserRowActions({
  row,
  roles,
  rolesIncomplete,
}: {
  row: { user: UserPublic; name: string };
  roles: RolePublic[];
  rolesIncomplete?: boolean;
}) {
  const actor = useSessionUser();
  const { user, name } = row;
  const queryClient = useQueryClient();
  const [manageOpen, setManageOpen] = useState(false);
  const updateUserMutation = useAuthUpdateUser();
  const stepUp = useStepUpRetry();

  async function toggleActive(afterStepUp = false) {
    try {
      await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { is_active: !user.is_active },
      });
    } catch (error) {
      if (isStepUpRequired(error)) {
        // First refusal: ask for the code here and retry once. A second refusal
        // after a good code is the console-only case (#3453).
        if (afterStepUp) {
          toast.error(REACTIVATE_STEP_UP_MESSAGE);
        } else {
          stepUp.ask(() => toggleActive(true));
        }
        return;
      }
      const failure = describeSuperuserFailure(error);
      if (failure.unexpected) reportError(error, "user-row-actions");
      toast.error(failure.message);
      return;
    }
    await queryClient.invalidateQueries({
      queryKey: authGetUsersQueryKey({}),
    });
    toast.success(
      `${user.username} ${user.is_active ? "deactivated" : "reactivated"}`
    );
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
            <DropdownMenuItem onClick={() => setManageOpen(true)}>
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
          if (!next) stepUp.cancel();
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

      <ManageUserDialog
        onOpenChange={setManageOpen}
        open={manageOpen}
        roles={roles}
        rolesIncomplete={rolesIncomplete}
        user={user}
      />
    </>
  );
}
