import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { searchAccount } from "@/lib/account-search";
import { AccountSearch } from "./account-search";

const NO_MATCH = /Nothing matches/u;
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

describe("searchAccount", () => {
  it("returns nothing for an empty query", () => {
    expect(searchAccount("   ")).toEqual([]);
  });

  it("matches titles and keywords, case-insensitively, on every word", () => {
    const titles = searchAccount("PASSWORD").map((entry) => entry.title);
    expect(titles).toContain("Password");
    expect(searchAccount("lost device").map((e) => e.title)).toEqual([
      "Recovery codes",
    ]);
    expect(searchAccount("zzzz")).toEqual([]);
  });

  it('finds the download of your data for "download" and "data", above the delete page', () => {
    expect(searchAccount("download").map((e) => e.href)).toEqual([
      "/your-data",
    ]);
    const data = searchAccount("data").map((e) => e.href);
    expect(data.slice(0, 2)).toEqual(["/your-data", "/delete-account"]);
  });

  it("finds the photo, the details and the theme on their new pages (#2476)", () => {
    const hrefFor = (query: string, title: string) =>
      searchAccount(query).find((entry) => entry.title === title)?.href;
    expect(hrefFor("personal info", "Personal info")).toBe("/profile");
    expect(hrefFor("username", "Personal info")).toBe("/profile");
    expect(hrefFor("member since", "Personal info")).toBe("/profile");
    expect(hrefFor("photo", "Profile photo")).toBe("/profile#profile-photo");
    expect(hrefFor("dark", "Appearance: light, dark or system")).toBe(
      "/appearance"
    );
    // Nothing in the index points at a place on the home page any more.
    expect(
      searchAccount("a").filter((entry) => entry.href.startsWith("/#"))
    ).toEqual([]);
  });
});

function type(value: string, name?: string) {
  fireEvent.change(screen.getByRole("searchbox", name ? { name } : {}), {
    target: { value },
  });
}

describe("AccountSearch", () => {
  it("filters as you type and links each match", () => {
    render(<AccountSearch />);
    expect(screen.queryByRole("link")).toBeNull();

    type("sessions", "Search your Barrels account");
    expect(screen.getByRole("link", { name: "Your devices" })).toHaveAttribute(
      "href",
      "/security/sessions"
    );
    expect(screen.queryByRole("link", { name: "Rewards" })).toBeNull();
  });

  it("says when nothing matches", () => {
    render(<AccountSearch />);
    type("qqq");
    expect(screen.getByText(NO_MATCH)).toBeInTheDocument();
  });

  it("opens the first match on Enter", () => {
    render(<AccountSearch />);
    type("rewards");
    fireEvent.submit(screen.getByRole("searchbox"));
    expect(push).toHaveBeenCalledWith("/rewards");
  });
});
