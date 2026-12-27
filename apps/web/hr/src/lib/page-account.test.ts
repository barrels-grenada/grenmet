import { describe, expect, it } from "vitest";
import {
  isPageRefusal,
  PAGE_ACCOUNT_FIELD,
  pageAccountRefusal,
} from "./page-account";

const ANA = { email: "ana@example.com", name: "Ana Example", userId: "ana" };

function from(account?: string) {
  const data = new FormData();
  if (account !== undefined) {
    data.set(PAGE_ACCOUNT_FIELD, account);
  }
  return data;
}

describe("pageAccountRefusal", () => {
  it("lets the person who opened the page go on", () => {
    expect(pageAccountRefusal(from("ana"), ANA)).toBeNull();
  });

  it("names who is signed in when the page belongs to somebody else", () => {
    expect(pageAccountRefusal(from("ben"), ANA)).toContain(
      "Ana Example is signed in now"
    );
    expect(pageAccountRefusal(from("ben"), { ...ANA, name: null })).toContain(
      "ana@example.com is signed in now"
    );
  });

  it("asks for a reload when the form names nobody", () => {
    for (const data of [from(), from("")]) {
      expect(pageAccountRefusal(data, ANA)).toContain("reload the page");
    }
  });

  it("knows its own refusals from other errors", () => {
    const message = pageAccountRefusal(from("ben"), ANA) ?? "";
    expect(isPageRefusal({ message, status: "error" })).toBe(true);
    expect(isPageRefusal({ message: "Choose a day.", status: "error" })).toBe(
      false
    );
  });
});
