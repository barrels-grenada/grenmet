import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadReadSignConfirmations } from "@/lib/hr-read-sign";
import ConfirmationsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-read-sign", () => ({
  READ_SIGN_PAGE_SIZE: 20,
  loadReadSignConfirmations: vi.fn(),
}));

const ID = "44444444-4444-4444-8444-444444444444";
const ORG = "11111111-1111-4111-8111-111111111111";
const VERSION_ONE = /^Version 1/u;
const FINGERPRINT = /: a{64}$/u;
const OPERATIONS = /^Operations · /u;

async function show(organisation: string, count = 21) {
  vi.mocked(loadReadSignConfirmations).mockResolvedValue({
    ok: true,
    value: {
      count,
      data:
        count > 0
          ? [
              {
                account_name: "Grace Hopper",
                confirmed_at: "2026-12-01T14:00:00Z",
                department_name: "Operations",
                id: ID,
                signer_name: "Ada Lovelace",
                user_id: ID,
              },
            ]
          : [],
      document_id: ID,
      organisation_id: organisation,
      page: 1,
      size: 20,
      title: "Ramp procedure",
      version_number: 1,
      versions: [
        {
          confirmed: 0,
          file_sha256: "b".repeat(64),
          number: 2,
          published_at: "2026-12-10T14:00:00Z",
        },
        {
          confirmed: count,
          file_sha256: "a".repeat(64),
          number: 1,
          published_at: "2026-11-01T14:00:00Z",
        },
      ],
    },
  });
  render(
    await ConfirmationsPage({
      params: Promise.resolve({ documentId: ID, orgSlug: "gaa" }),
      searchParams: Promise.resolve({ version: "1" }),
    })
  );
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      {
        id: ORG,
        name: "Grenada Airports Authority",
        scope: "ALL",
        slug: "gaa",
      },
    ],
  });
});

describe("All confirmations (/<orgSlug>/read-and-sign/<id>/confirmations)", () => {
  it("shows name, department and time of an earlier version", async () => {
    await show(ORG);
    expect(loadReadSignConfirmations).toHaveBeenLastCalledWith("tok-1", ID, {
      page: 1,
      version: 1,
    });
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText(OPERATIONS)).toBeInTheDocument();
    expect(
      screen.getByText("Account 44444444, now named Grace Hopper")
    ).toBeInTheDocument();
    expect(screen.getByText(FINGERPRINT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: VERSION_ONE })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      `/gaa/read-and-sign/${ID}/confirmations?page=2&version=1`
    );
  });

  it("says so when nobody confirmed the version", async () => {
    await show(ORG, 0);
    expect(
      screen.getByText("Nobody has confirmed this version.")
    ).toBeInTheDocument();
  });

  it("is not found under another organisation of the same person", async () => {
    await expect(show("another-organisation")).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });
});
