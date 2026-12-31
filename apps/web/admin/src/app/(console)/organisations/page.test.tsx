import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { visibleNav } from "@/components/console-nav";

const auth = vi.hoisted(() => ({
  authApiFetch: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
  readSessionCookie: vi.fn(),
}));
vi.mock("@barrelsgd/auth/server", () => auth);

// The async section is rendered separately in organisation-table.test.tsx.
const results = vi.hoisted(() => vi.fn());
vi.mock("@/components/organisation-table", () => ({
  OrganisationResults: results,
}));

const joinRequests = vi.hoisted(() => vi.fn());
vi.mock("@/components/join-requests-section", () => ({
  JoinRequestsSection: joinRequests,
}));

const { default: OrganisationsPage } = await import("./page");

async function renderPage(keys: string[], isSuperuser = false) {
  auth.readSessionCookie.mockResolvedValue("session");
  auth.exchangeSessionForAccessToken.mockResolvedValue({
    access_token: "token",
    user: {
      is_active: true,
      is_superuser: isSuperuser,
      email: "",
      full_name: "",
    },
  });
  auth.authApiFetch.mockResolvedValue({ console_keys: keys });
  render(
    await OrganisationsPage({ searchParams: Promise.resolve({ q: "air" }) })
  );
}

describe("Organisations page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows readers navigation and search without creation", async () => {
    const keys = ["app.barrels-admin.access", "organisations.platform.read"];
    const urls = visibleNav({ isSuperuser: false, keys }).flatMap((group) =>
      group.items.map((item) => item.url)
    );
    expect(urls).toEqual(["/", "/organisations"]);
    await renderPage(keys);
    const search = screen.getByRole("searchbox", { name: "Search" });
    expect(search).toHaveValue("air");
    expect(screen.queryByRole("link")).toBeNull();
    expect(results.mock.calls[0]?.[0]).toMatchObject({
      accessToken: "token",
      filters: { page: 1, q: "air" },
      isSuperuser: false,
    });
  });

  it("refuses unrelated holders before reading any organisations", async () => {
    await renderPage(["app.barrels-admin.access", "user.read.all"]);
    expect(
      screen.getByRole("heading", { name: "Barrels staff only" })
    ).toBeInTheDocument();
    expect(results).not.toHaveBeenCalled();
  });

  it("superuser retains all controls", async () => {
    await renderPage([], true);
    const create = screen.getByRole("link", { name: "New organisation" });
    expect(create).toHaveAttribute("href", "/organisations/new");
    expect(results.mock.calls[0]?.[0]).toMatchObject({ isSuperuser: true });
  });
});
