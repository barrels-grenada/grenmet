/**
 * The account app is another host that does not exist in these journeys: each test
 * answers for it with a stub page.
 */
export const ACCOUNT_STUB = "http://account.e2e.test/";

/** Auth opens the account home through that app's own sign-in, for one account. */
export const ACCOUNT_HOME =
  /^http:\/\/account\.e2e\.test\/auth\/start\?returnTo=%2F&account=[0-9a-f-]{36}$/u;
