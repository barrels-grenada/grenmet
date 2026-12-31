import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadMyReadSign } from "@/lib/hr-read-sign";
import MyReadAndSignPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-read-sign", () => ({
  READ_SIGN_PAGE_SIZE: 20,
  loadMyReadSign: vi.fn(),
}));
vi.mock("./actions", () => ({ confirmReadSignAction: vi.fn() }));

const VERSION = "44444444-4444-4444-8444-444444444444";
const OPEN = /^Open the document/u;
const SIGNED = /Confirmed by Ada Lovelace on/u;

function item(changes: Record<string, unknown> = {}) {
  return {
    version_id: VERSION,
    title: "Ramp procedure",
    version_number: 2,
    change_note: "New speed limit",
    due_on: "2099-01-01",
    opened_at: null,
    confirmed_at: null,
    signer_name: null,
    ...changes,
  };
}

async function show(data: ReturnType<typeof item>[], waiting: number) {
  vi.mocked(loadMyReadSign).mockResolvedValue({
    ok: true,
    value: { data, count: data.length, page: 1, size: 20, waiting },
  });
  render(
    await MyReadAndSignPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "gaa",
        name: "Grenada Airports Authority",
        scope: "SELF",
      },
    ],
  });
});

describe("Read and sign (/<orgSlug>/me/read-and-sign)", () => {
  it("offers the document as a form that names its person, and a form to confirm it", async () => {
    await show([item()], 1);
    const form = screen.getByRole("button", { name: OPEN }).closest("form");
    expect(form).toHaveAttribute(
      "action",
      `/gaa/me/read-and-sign/${VERSION}/download`
    );
    expect(form).toHaveAttribute("method", "post");
    expect(form?.querySelector('input[name="page_account"]')).not.toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "I have read and understood it" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Late")).not.toBeInTheDocument();
  });

  it("marks a document past its date as late", async () => {
    await show([item({ due_on: "2020-01-01" })], 1);
    expect(screen.getByText("Late")).toBeInTheDocument();
  });

  it("shows the name and no form once it is confirmed", async () => {
    await show(
      [
        item({
          confirmed_at: "2026-12-20T14:00:00Z",
          opened_at: "2026-12-20T13:00:00Z",
          signer_name: "Ada Lovelace",
        }),
      ],
      0
    );
    expect(screen.getByText(SIGNED)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.getByText("You have confirmed everything.")
    ).toBeInTheDocument();
  });

  it("never shows a failed read as nothing to sign", async () => {
    vi.mocked(loadMyReadSign).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(
      await MyReadAndSignPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
  });
});
