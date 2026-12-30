import { beforeEach, expect, it, vi } from "vitest";
import { deleteMySignature, saveMySignature } from "@/lib/hr-my-signature";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { deleteSignatureAction, saveSignatureAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "org-1", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-my-signature", () => ({
  deleteMySignature: vi.fn(),
  saveMySignature: vi.fn(),
}));

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const DONE = { ok: true as const, value: null };

function form(values: Record<string, string>, account = "signed-in") {
  const data = new FormData();
  data.set("page_account", account);
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(saveMySignature).mockResolvedValue(DONE);
  vi.mocked(deleteMySignature).mockResolvedValue(DONE);
});

it("saves a PNG picture, and nothing else", async () => {
  const save = (image: string) =>
    saveSignatureAction("gaa", SETUP_FORM_IDLE, form({ image }));
  for (const image of [
    "",
    "data:image/svg+xml;base64,PHN2Zz4=",
    `data:image/png;base64,${"A".repeat(340_000)}`,
  ]) {
    expect((await save(image)).status).toBe("error");
  }
  expect(saveMySignature).not.toHaveBeenCalled();
  expect((await save(PNG)).status).toBe("done");
  expect(saveMySignature).toHaveBeenCalledWith("tok-1", PNG);
});

it("refuses a page that was opened by somebody else", async () => {
  const state = await saveSignatureAction(
    "gaa",
    SETUP_FORM_IDLE,
    form({ image: PNG }, "another-person")
  );
  expect(state.status).toBe("error");
  expect(saveMySignature).not.toHaveBeenCalled();
});

it("deletes the signature only after the box is ticked", async () => {
  const remove = (values: Record<string, string>) =>
    deleteSignatureAction("gaa", SETUP_FORM_IDLE, form(values));
  expect((await remove({})).status).toBe("error");
  expect(deleteMySignature).not.toHaveBeenCalled();
  expect((await remove({ sure: "on" })).status).toBe("done");
});
