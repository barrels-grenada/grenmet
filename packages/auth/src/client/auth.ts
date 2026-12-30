"use client";

async function revokeSession(path: string): Promise<void> {
  try {
    await fetch(path, {
      credentials: "same-origin",
      method: "POST",
    });
  } catch {
    // Always continue to sign-in handoff, even on network failure.
  }
}

/**
 * For a session that answers no longer: nobody pressed "Sign out", so the route lets go
 * of this app's session only (`session=ended`) and the person signs in again.
 */
export function signOut(signInPath = "/signin"): void {
  if (typeof window === "undefined") return;

  // revokeSession() swallows its own failure, so the redirect always runs.
  void revokeSession("/auth/logout?session=ended").finally(() => {
    window.location.replace(signInPath);
  });
}
