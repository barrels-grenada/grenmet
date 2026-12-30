import "server-only";

import type { ReactNode } from "react";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";
import { PageOf } from "./per-account";

/**
 * The body of a page that reads a person's records on the server, with the person of
 * the same session: it is shown only in a tab that this person opened.
 */
export async function ownPage(body: ReactNode): Promise<ReactNode> {
  const token = await readSessionCookie();
  // The layout sends a visitor without a session to the sign-in page.
  if (!token) return null;
  const { user } = await exchangeSessionForAccessToken(token);
  const { email, full_name, id } = user;
  return <PageOf user={{ email, full_name, id }}>{body}</PageOf>;
}
