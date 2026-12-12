"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import {
  continuePath,
  parseHandoffRequest,
  pkceFromQuery,
  startHandoff,
  withoutPrompt,
} from "@/lib/handoff";
import {
  clearSessionCookie,
  logoutSession,
  readSessionCookie,
} from "@/lib/session";

/** "Join <app>": grant the app's default role, then continue into it. */
export async function joinApp(formData: FormData): Promise<void> {
  const request = parseHandoffRequest(
    String(formData.get("app") ?? ""),
    String(formData.get("state") ?? ""),
    pkceFromQuery((name) => {
      const value = formData.get(name);
      return typeof value === "string" ? value : null;
    })
  );
  if (!request) redirect("/");
  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    redirect(
      `/?app=${request.app}&returnTo=${encodeURIComponent(continuePath(request))}`
    );
  }
  const result = await startHandoff(request, sessionToken, true);
  redirect(result.kind === "redirect" ? result.url : continuePath(request));
}

/**
 * "Sign in again" (`prompt=login`): ends this browser's account session, then
 * signs in from scratch and returns to /continue without the prompt, so the
 * next code is issued only after a fresh credential. Other devices keep theirs.
 */
export async function signInAgain(formData: FormData): Promise<void> {
  const request = parseHandoffRequest(
    String(formData.get("app") ?? ""),
    String(formData.get("state") ?? ""),
    pkceFromQuery((name) => {
      const value = formData.get(name);
      return typeof value === "string" ? value : null;
    })
  );
  if (!request) redirect("/");
  const sessionToken = await readSessionCookie();
  if (sessionToken) {
    try {
      await logoutSession(sessionToken);
    } catch {
      // The cookie is cleared below either way.
    }
  }
  await clearSessionCookie();
  redirect(
    `/?${new URLSearchParams({ app: request.app, returnTo: continuePath(withoutPrompt(request)) })}` as Route
  );
}
