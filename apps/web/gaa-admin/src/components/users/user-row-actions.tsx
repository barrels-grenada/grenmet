"use client";

import {
  authGetUsersQueryKey,
  type RolePublic,
  type UserPublic,
  useAuthUpdateUser,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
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

export function UserRowActions({
  row,
  roles,
}: {
  row: { user: UserPublic; name: string };
  roles: RolePublic[];
}) {
  const actor = useSessionUser();
  const { user, name } = row;
  const queryClient = useQueryClient();
  const [manageOpen, setManageOpen] = useState(false);
  const updateUserMutation = useAuthUpdateUser();

  async function toggleActive() {
    try {
      await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { is_active: !user.is_active },
      });
    } catch (error) {
      if (isStepUpRequired(error)) {
        toast.error(REACTIVATE_STEP_UP_MESSAGE);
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
                  onClick={toggleActive}
                  variant={user.is_active ? "destructive" : "default"}
                >
                  {user.is_active ? "Deactivate user" : "Reactivate account"}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <ManageUserDialog
        onOpenChange={setManageOpen}
        open={manageOpen}
        roles={roles}
        user={user}
      />
    </>
  );
}
