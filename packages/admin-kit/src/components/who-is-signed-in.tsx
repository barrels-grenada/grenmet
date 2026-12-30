"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { CircleUser } from "lucide-react";
import type { NavUserSignOut } from "./nav-user";

export interface WhoIsSignedInProps {
  readonly name: string;
  /** Ends the sign-in on this computer only: the app's own `/auth/logout`. */
  readonly signOut: NavUserSignOut;
}

/**
 * The signed-in person in the top bar, always on screen, with "Not you?" beside it.
 * A sign-in stays open for hours, so the next person at a computer must see at once
 * whose name their work would carry. Signing out can lose typed work, so it asks first.
 */
export function WhoIsSignedIn({ name, signOut }: WhoIsSignedInProps) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            className="h-auto min-h-8 max-w-full gap-1.5 px-2 font-normal sm:max-w-72 pointer-coarse:min-h-11"
            type="button"
            variant="ghost"
          />
        }
      >
        <CircleUser aria-hidden="true" />
        <span className="sr-only">Signed in as</span>{" "}
        <span className="truncate font-medium">{name}</span>{" "}
        <span className="shrink-0 underline underline-offset-4">Not you?</span>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            Signed in as {name}
          </DialogTitle>
          <DialogDescription>
            What you save is recorded under this name. If you are somebody else,
            sign {name} out here and sign in as yourself. That can end the other
            staff apps on this computer too, and typed work that is not saved
            can be lost, so ask {name} first. The next page says whether this
            browser is still signed in.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter showCloseButton>
          <form action={signOut.action} method="post">
            {Object.entries(signOut.fields ?? {}).map(([field, value]) => (
              <input key={field} name={field} type="hidden" value={value} />
            ))}
            <Button className="min-h-11 w-full" type="submit">
              Sign out here
            </Button>
          </form>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
