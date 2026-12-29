import { beforeEach, describe, expect, it, vi } from "vitest";

const { envValues } = vi.hoisted(() => ({
  envValues: {
    ACCOUNT_APP_URL: undefined as string | undefined,
    ACCOUNT_SSO_ENABLED: undefined as string | undefined,
    NODE_ENV: "production" as string,
  },
}));

vi.mock("@/lib/env", () => ({ env: envValues }));

import {
  accountPageHref,
  accountPageUrl,
  accountPageUrlFor,
  accountSsoEnabled,
} from "./account-links";

beforeEach(() => {
  envValues.ACCOUNT_APP_URL = undefined;
  envValues.ACCOUNT_SSO_ENABLED = "true";
  envValues.NODE_ENV = "production";
});

describe("accountPageUrl", () => {
  it("builds each moved page on the configured account host", () => {
    envValues.ACCOUNT_APP_URL = "https://account.barrels.gd";

    expect(accountPageUrl("/security")).toBe(
      "https://account.barrels.gd/security"
    );
    expect(accountPageUrl("/security/password")).toBe(
      "https://account.barrels.gd/security/password"
    );
    expect(accountPageUrl("/security/sessions")).toBe(
      "https://account.barrels.gd/security/sessions"
    );
  });

  it("uses the account dev port only in development", () => {
    envValues.NODE_ENV = "development";
    envValues.ACCOUNT_SSO_ENABLED = undefined;
    expect(accountPageUrl("/security")).toBe("http://localhost:3018/security");
  });

  it("returns no URL in production when the host is not configured, so no redirect is guessed", () => {
    expect(accountPageUrl("/security/password")).toBeNull();
  });

  it("links to auth's home, not a guessed host, when the host is unknown", () => {
    expect(accountPageHref("/security")).toBe("/");
    envValues.ACCOUNT_APP_URL = "https://account.barrels.gd";
    expect(accountPageHref("/security")).toBe(
      "https://account.barrels.gd/security"
    );
  });
});

describe("when account sign-in is not configured (#2307)", () => {
  beforeEach(() => {
    envValues.ACCOUNT_APP_URL = "https://account.barrels.gd";
  });

  it.each([undefined, "", "false", "0", "no"])(
    "builds no URL for ACCOUNT_SSO_ENABLED=%j in production",
    (value) => {
      envValues.ACCOUNT_SSO_ENABLED = value;
      expect(accountSsoEnabled()).toBe(false);
      expect(accountPageUrl("/security")).toBeNull();
      expect(accountPageUrl("/organisations/org_1/rewards")).toBeNull();
    }
  );

  it("keeps links on auth's home", () => {
    envValues.ACCOUNT_SSO_ENABLED = "";
    expect(accountPageHref("/security")).toBe("/");
  });

  it.each(["true", "TRUE", " 1 "])("is on for %j", (value) => {
    envValues.ACCOUNT_SSO_ENABLED = value;
    expect(accountSsoEnabled()).toBe(true);
    expect(accountPageUrl("/")).toBe("https://account.barrels.gd/");
  });

  it("is on by default in development and still switched off by an explicit false", () => {
    envValues.NODE_ENV = "development";
    envValues.ACCOUNT_SSO_ENABLED = undefined;
    expect(accountSsoEnabled()).toBe(true);
    envValues.ACCOUNT_SSO_ENABLED = "false";
    expect(accountSsoEnabled()).toBe(false);
  });
});

describe("accountPageUrlFor", () => {
  it("opens the page through the account app's sign-in, for one account", () => {
    envValues.ACCOUNT_APP_URL = "https://account.barrels.gd";
    expect(accountPageUrlFor("ann", "/security")).toBe(
      "https://account.barrels.gd/auth/start?returnTo=%2Fsecurity&account=ann"
    );
  });

  it("goes through the sign-in also when it is not known who is signed in", () => {
    envValues.ACCOUNT_APP_URL = "https://account.barrels.gd";
    expect(accountPageUrlFor(null, "/delete-account")).toBe(
      "https://account.barrels.gd/auth/start?returnTo=%2Fdelete-account"
    );
  });

  it("gives nothing without a known account host", () => {
    expect(accountPageUrlFor("ann", "/")).toBeNull();
  });
});
