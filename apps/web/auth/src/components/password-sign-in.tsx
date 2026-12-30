"use client";

import dynamic from "next/dynamic";

/**
 * The password form in its own file for the browser: most people sign in with a
 * code, so the first page does not carry it (first-load-js-budget.json). It is
 * still drawn on the server, so nothing moves when it loads.
 */
export const PasswordSignIn = dynamic(() =>
  import("@/components/SignInForm").then((form) => form.SignInForm)
);
