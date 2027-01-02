import { beforeEach, describe, expect, it, vi } from "vitest";
import PublicLayout from "./layout";

const country = vi.hoisted(() => ({ value: null as string | null }));
const getSession = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(country.value ? { "cf-ipcountry": country.value } : {}),
}));
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/data/viewer", () => ({ getViewer: async () => ({ id: "guest" }) }));
vi.mock("@/components/site/site-chrome", () => ({
  SiteBottomNav: () => null,
  SiteFooter: () => null,
  SiteHeader: () => null,
}));

async function analytics() {
  const element = await PublicLayout({ children: null });
  return element.props;
}

beforeEach(() => {
  country.value = null;
  getSession.mockResolvedValue(null);
});

describe("the public layout's analytics settings", () => {
  it.each([
    ["GD", "accepted"],
    ["FR", "declined"],
    ["MQ", "declined"],
    [null, "declined"],
  ])("starts from the visitor's country header (%s)", async (code, choice) => {
    country.value = code;
    expect(await analytics()).toMatchObject({
      countOnly: false,
      regionDefault: choice,
    });
  });

  it("identifies a signed-in member by account id", async () => {
    getSession.mockResolvedValue({
      recordedUnder13: false,
      userId: "account-1",
    });
    expect(await analytics()).toMatchObject({
      countOnly: false,
      userId: "account-1",
    });
  });

  it("only counts a member recorded as under 13 and passes no id", async () => {
    getSession.mockResolvedValue({
      recordedUnder13: true,
      userId: "account-1",
    });
    expect(await analytics()).toMatchObject({ countOnly: true, userId: null });
  });
});
