import { describe, expect, it } from "vitest";
import { needsFreshSignIn, ownOrigin } from "./passkeys";

describe("needsFreshSignIn", () => {
  it("is true for a 403 with a fresh-sign-in code", () => {
    for (const code of [
      "recent_sign_in_required",
      "two_step_session_required",
    ]) {
      expect(needsFreshSignIn({ status: 403, data: { code } })).toBe(true);
    }
  });

  it("is false for other statuses, codes and shapes", () => {
    expect(
      needsFreshSignIn({
        status: 403,
        data: { code: "mailbox_proof_required" },
      })
    ).toBe(false);
    expect(
      needsFreshSignIn({
        status: 409,
        data: { code: "recent_sign_in_required" },
      })
    ).toBe(false);
    expect(needsFreshSignIn({ status: 403 })).toBe(false);
    expect(needsFreshSignIn(null)).toBe(false);
  });
});

describe("ownOrigin", () => {
  it("returns the configured origin without path or trailing slash", () => {
    expect(ownOrigin("https://account.barrels.gd/")).toBe(
      "https://account.barrels.gd"
    );
    expect(ownOrigin("http://localhost:3018/security")).toBe(
      "http://localhost:3018"
    );
  });
});
