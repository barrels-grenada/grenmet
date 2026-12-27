"use client";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import {
  closeAccountChange,
  useAccountChange,
} from "@/lib/page-account-client";

/**
 * Says that a write was refused because another person signed in, in another tab of
 * this browser, after the page was opened. The page behind it stays as it is.
 */
export function AccountChanged() {
  const change = useAccountChange();
  if (!change) return null;
  const { moved, page, signedIn } = change;
  // One person can have two accounts under the same name.
  const sameName = page.name === signedIn.name;
  const pageName = sameName ? page.email : page.name;
  const signedInName = sameName ? signedIn.email : signedIn.name;
  return (
    <AlertDialog onOpenChange={(open) => !open && closeAccountChange()} open>
      <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Not done: {signedInName} is signed in now
          </AlertDialogTitle>
          <AlertDialogDescription>
            {moved
              ? `The step you took before you moved on was not recorded: ${pageName} opened the page. What you see now is not what that step was for.`
              : `${pageName} opened this page. This step was not recorded under the name of ${signedInName}, and what you typed is still here.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-sm">
          <li>
            Are you {pageName}? Keep this page open. Ask {signedInName} first:
            the next step signs {signedInName} out everywhere, also on other
            computers and phones. Then, in{" "}
            <a
              className="text-primary underline"
              href="/"
              rel="noopener"
              target="_blank"
            >
              a new tab
            </a>
            , choose Log out of all apps and sign in as yourself.{" "}
            {moved
              ? "Then go back to where you took that step, check what is there and do it again. Do not press the same button here instead."
              : "Come back here and press the button again."}
          </li>
          <li>
            Are you {signedInName}? Reload this page before you enter anything.
            What {pageName} typed then leaves this page, so ask first.
          </li>
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Close</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
