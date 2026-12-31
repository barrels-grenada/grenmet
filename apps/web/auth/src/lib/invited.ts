import type { Route } from "next";

/**
 * Where a new member of staff goes on after the code: a path of this app, which
 * opens their next step in the account app for the person who just signed in.
 */
export const INVITED_START = "/invited/start" as Route;

/** Invitation, code, quick way back in, "You're set". */
export const STAFF_STEPS = 4;
