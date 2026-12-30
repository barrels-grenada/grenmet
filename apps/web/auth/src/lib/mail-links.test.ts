import { describe, expect, it } from "vitest";
import { mailLinkFor } from "./mail-links";

describe("mailLinkFor", () => {
  it.each([
    ["jane@gmail.com", "Open Gmail"],
    ["jane@Outlook.com", "Open Outlook"],
    ["jane@hotmail.com", "Open Outlook"],
  ])("offers the inbox of %s, over https", (email, label) => {
    const link = mailLinkFor(email);
    expect(link?.label).toBe(label);
    expect(link?.href.startsWith("https://")).toBe(true);
  });

  it("offers nothing for an address that does not say where its mail is", () => {
    expect(mailLinkFor("jane@work.example")).toBeNull();
    expect(mailLinkFor("")).toBeNull();
  });
});
