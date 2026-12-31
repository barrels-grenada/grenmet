import type { Route } from "next";
import { redirect } from "next/navigation";
import { accountPageUrlFor } from "@/lib/account-links";
import { INVITED_START } from "@/lib/invited";
import { signInPath } from "@/lib/sign-in-links";
import { signedInPerson } from "@/lib/signed-in-person";

export const dynamic = "force-dynamic";

/** From the code to step 3, in the account app, for the person signed in here. */
export async function GET(): Promise<never> {
  const person = await signedInPerson();
  if (!person) redirect(signInPath("/", { returnTo: INVITED_START }));
  redirect((accountPageUrlFor(person.id, "/welcome/work") ?? "/") as Route);
}
