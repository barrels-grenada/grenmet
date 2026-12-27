import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ configureApiClient: vi.fn() }));
vi.mock("@barrelsgd/api-client", () => api);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

async function openPage(account?: string) {
  const { DeskApiClient } = await import("./api-client");
  return { DeskApiClient, page: render(<DeskApiClient account={account} />) };
}

const sentHeaders = () =>
  api.configureApiClient.mock.calls[0]?.[0].getHeaders();

describe("DeskApiClient", () => {
  it("names the account of the page on every call", async () => {
    await openPage("ana");
    expect(sentHeaders()).toEqual({ "x-page-account": "ana" });
  });

  it("keeps naming the first account until the page is loaded again", async () => {
    const { DeskApiClient, page } = await openPage("ana");
    page.rerender(<DeskApiClient account="ben" />);
    expect(sentHeaders()).toEqual({ "x-page-account": "ana" });
  });

  it("names nobody on the signed-out page", async () => {
    await openPage();
    expect(sentHeaders()).toEqual({});
  });
});
