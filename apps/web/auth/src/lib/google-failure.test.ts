import { ResponseError } from "@barrelsgd/api-client";
import { AuthApiError } from "@barrelsgd/auth";
import { describe, expect, it } from "vitest";
import {
  BROWSER_MISMATCH_DETAIL,
  classifyGoogleFailure,
  DOMAIN_DETAIL,
  EMAIL_MISMATCH_DETAIL,
  failureForOutcome,
  NO_ACCOUNT_DETAIL,
  parseGoogleFailure,
  STATE_EXPIRED_DETAIL,
} from "./google-failure";

function apiError(status: number, data: unknown) {
  return new ResponseError({
    data,
    status,
    statusText: "error",
    request: new Request("https://api.test/x"),
    response: new Response(null, { status }),
  });
}

// The literal sentence the API sends. The API test
// test_google_without_matching_account_returns_the_pinned_detail pins it on its side.
const API_NO_ACCOUNT_SENTENCE =
  "No active Barrels account is available for that Google email.";

describe("classifyGoogleFailure", () => {
  it("matches the sentence the API sends, word for word", () => {
    expect(NO_ACCOUNT_DETAIL).toBe(API_NO_ACCOUNT_SENTENCE);
  });

  it("recognises the API's no-account 403 by its stable detail", () => {
    expect(
      classifyGoogleFailure(apiError(403, { detail: API_NO_ACCOUNT_SENTENCE }))
    ).toBe("no-account");
  });

  // What the real call throws: lib/modern-auth.ts goes through @barrelsgd/auth.
  it("reads the refusals that the auth transport throws", () => {
    expect(
      classifyGoogleFailure(new AuthApiError(403, API_NO_ACCOUNT_SENTENCE))
    ).toBe("no-account");
    expect(
      classifyGoogleFailure(new AuthApiError(400, STATE_EXPIRED_DETAIL))
    ).toBe("expired");
    expect(classifyGoogleFailure(new AuthApiError(503, "down"))).toBe(
      "unexpected"
    );
  });

  it("knows a closed account by its code, not its sentence", () => {
    expect(
      classifyGoogleFailure(
        new AuthApiError(403, "Any words", [], "account_closed")
      )
    ).toBe("closed");
  });

  it("does not treat the same detail on another status as no account", () => {
    expect(
      classifyGoogleFailure(apiError(400, { detail: API_NO_ACCOUNT_SENTENCE }))
    ).toBe("refused");
  });

  it("matches the other sentences the API sends, word for word", () => {
    expect(BROWSER_MISMATCH_DETAIL).toBe("Google sign-in browser mismatch");
    expect(STATE_EXPIRED_DETAIL).toBe(
      "Link expired or already used. Request a new link."
    );
    expect(DOMAIN_DETAIL).toBe(
      "Use verified email/password; Google must manage this email domain."
    );
    expect(EMAIL_MISMATCH_DETAIL).toBe(
      "Google email does not match this account. Verify the current email first."
    );
  });

  it.each([
    [403, DOMAIN_DETAIL, "domain"],
    [403, EMAIL_MISMATCH_DETAIL, "mismatch"],
    [400, BROWSER_MISMATCH_DETAIL, "expired"],
    [400, STATE_EXPIRED_DETAIL, "expired"],
  ])("classifies %i %s as %s", (status, detail, outcome) => {
    expect(classifyGoogleFailure(apiError(status, { detail }))).toBe(outcome);
  });

  it("needs the matching status for each detail", () => {
    expect(
      classifyGoogleFailure(apiError(400, { detail: DOMAIN_DETAIL }))
    ).toBe("refused");
    expect(
      classifyGoogleFailure(apiError(403, { detail: STATE_EXPIRED_DETAIL }))
    ).toBe("refused");
  });

  it("keeps the sign-up rate limit 429 generic", () => {
    expect(
      classifyGoogleFailure(
        apiError(429, { detail: "Too many sign-ups. Try again later." })
      )
    ).toBe("refused");
  });

  it("keeps other 400s generic", () => {
    expect(
      classifyGoogleFailure(
        apiError(400, { detail: "Google sign-in failed. Start again." })
      )
    ).toBe("refused");
  });

  it("treats a 4xx with no readable body as refused", () => {
    expect(classifyGoogleFailure(apiError(400, undefined))).toBe("refused");
    expect(classifyGoogleFailure(apiError(403, "text"))).toBe("refused");
  });

  it("treats 5xx API errors as unexpected", () => {
    expect(
      classifyGoogleFailure(apiError(503, { detail: "Google not configured" }))
    ).toBe("unexpected");
  });

  it("treats anything that is not an API response as unexpected", () => {
    expect(classifyGoogleFailure(new TypeError("fetch failed"))).toBe(
      "unexpected"
    );
    expect(classifyGoogleFailure("boom")).toBe("unexpected");
    expect(classifyGoogleFailure(undefined)).toBe("unexpected");
  });
});

describe("failureForOutcome and parseGoogleFailure", () => {
  it("maps only the no-account outcome to the no-account page", () => {
    expect(failureForOutcome("no-account")).toBe("no-account");
    expect(failureForOutcome("domain")).toBe("domain");
    expect(failureForOutcome("mismatch")).toBe("mismatch");
    expect(failureForOutcome("expired")).toBe("expired");
    expect(failureForOutcome("refused")).toBe("failed");
    expect(failureForOutcome("unexpected")).toBe("failed");
  });

  it("accepts only the known reason values, otherwise the generic page", () => {
    expect(parseGoogleFailure("no-account")).toBe("no-account");
    expect(parseGoogleFailure("failed")).toBe("failed");
    for (const reason of ["cancelled", "expired", "domain", "mismatch"]) {
      expect(parseGoogleFailure(reason)).toBe(reason);
    }
    expect(parseGoogleFailure("<script>")).toBe("failed");
    expect(parseGoogleFailure(null)).toBe("failed");
  });
});
