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
 * this browser, after the page was opened. The page behind it stays as it is, but can
 * show another day by the time of the answer or after it: the words hold for both.
 */
export function AccountChanged() {
  const change = useAccountChange();
  if (!change) return null;
  const { page, signedIn } = change;
  // One person can have two accounts under the same name.
  const sameName = page.name === signedIn?.name;
  const pageName = sameName ? page.email : page.name;
  const signedInName =
    (sameName ? signedIn?.email : signedIn?.name) ?? "another person";
  return (
    <AlertDialog onOpenChange={(open) => !open && closeAccountChange()} open>
      <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Not done: {signedInName} is signed in now
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pageName} opened this page. The step was not recorded under the
            name of {signedInName}. What you typed is still here if you have not
            gone to another day or page since.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-sm">
          <li>
            Are you {pageName}? Keep this page open. Ask {signedInName} first:
            the next step signs {signedInName} out here, and can end the other
            staff apps on this computer too. Then, in{" "}
            <a
              className="text-primary underline"
              href="/"
              rel="noopener"
              target="_blank"
            >
              a new tab
            </a>
            , choose Not you? at the top and sign in as yourself. Come back here
            and check first that the page shows what your step was for: the same
            hour, day or person. Then do it again.
          </li>
          <li>
            Are you {signedIn ? signedInName : "somebody else"}? Reload this
            page before you enter anything. What {pageName} typed then leaves
            this page, so ask first.
          </li>
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Close</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
