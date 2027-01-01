"use client";
import type { UserPublic } from "@barrelsgd/api-client";
import {
  authGetUsersQueryKey,
  useAuthCreateOnboardingAccount,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { Field, FieldLabel } from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { reportError } from "@/lib/report-error";
import { AccountActivation } from "./account-activation";
import { CmsAccessControl } from "./cms-access-control";
import { OneChangeAtATime } from "./one-change";

interface CreateAccountDialogProps {
  /** The words of the list button where the new account is, when it is not in the list on screen. */
  listHint?: string;
  onCreated?: () => void;
  /** The size of the button that opens it, to fit the ones beside it. */
  size?: "default" | "sm";
}

export function CreateAccountDialog(props: CreateAccountDialogProps) {
  const actor = useSessionUser();
  return actor?.is_superuser ? <CreateAccount {...props} /> : null;
}
function CreateAccount({
  listHint,
  onCreated,
  size,
}: CreateAccountDialogProps) {
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = useAuthCreateOnboardingAccount();
  const rememberFocus = useKeepFocus(create.isPending);
  const queries = useQueryClient();
  // Each opening is its own and ends when the dialog closes: an answer that comes
  // after that only refreshes the list, whether the dialog is open again or not.
  const opening = useRef(0);
  async function submit(form: FormData) {
    setError(null);
    const mine = opening.current;
    try {
      const created = await create.mutateAsync({
        body: {
          first_name: String(form.get("first_name") ?? "").trim(),
          last_name: String(form.get("last_name") ?? "").trim(),
          email: String(form.get("email") ?? "").trim(),
          username: String(form.get("username") ?? "").trim(),
        },
      });
      // Before the list is read again: until then the form could be sent a second time.
      if (mine === opening.current) setUser(created);
      onCreated?.();
      await queries.invalidateQueries({ queryKey: authGetUsersQueryKey({}) });
    } catch (caught) {
      reportError(caught, "account-create");
      if (mine === opening.current)
        setError(
          "Unable to create the account. Check whether the email or username is already in use. Use Manage roles & access for an existing account."
        );
    }
  }
  return (
    <Dialog
      onOpenChange={(value) => {
        opening.current += 1;
        setOpen(value);
        if (!value) {
          setUser(null);
          setError(null);
        }
      }}
      open={open}
    >
      <DialogTrigger
        render={<Button size={size} type="button" variant="outline" />}
      >
        New account without email
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {user
              ? `Set up ${user.first_name}'s access`
              : "Create a work account"}
          </DialogTitle>
          <DialogDescription>
            Use a separate work identity. The person chooses their own password
            through a private activation link. HR workflow setup is separate.
          </DialogDescription>
        </DialogHeader>
        {user ? (
          <OneChangeAtATime>
            {listHint ? (
              <p className="text-sm">
                {user.first_name} is under “{listHint}”.
              </p>
            ) : null}
            <AccountActivation open={open} user={user} />
            <CmsAccessControl key={user.id} open={open} user={user} />
            <p className="text-muted-foreground text-sm">
              You can return to this account through Users → Manage roles &
              access. Complete department and employment details there when
              staff workflows are needed.
            </p>
          </OneChangeAtATime>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              // No form action: React 19 would reset every field when
              // mutateAsync throws, wiping what the admin typed.
              event.preventDefault();
              rememberFocus();
              // submit() reports and shows its own errors.
              void submit(new FormData(event.currentTarget));
            }}
          >
            {(
              [
                ["first_name", "First name"],
                ["last_name", "Last name"],
                ["username", "Username"],
                ["email", "Work email address"],
              ] as const
            ).map(([name, label]) => (
              <Field key={name}>
                <FieldLabel htmlFor={`activation-${name}`}>{label}</FieldLabel>
                <Input
                  id={`activation-${name}`}
                  name={name}
                  required
                  type={name === "email" ? "email" : "text"}
                />
              </Field>
            ))}
            <p className="text-muted-foreground text-sm">
              The work email identifies the account; its inbox does not need to
              work yet.
            </p>
            <Button disabled={create.isPending} type="submit">
              Create account
            </Button>
          </form>
        )}
        {error ? <p role="alert">{error}</p> : null}
      </DialogContent>
    </Dialog>
  );
}
