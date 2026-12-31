import { beforeEach, expect, it, vi } from "vitest";
import {
  deleteMySignature,
  loadMySignature,
  saveMySignature,
} from "@/lib/hr-my-signature";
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
  loadMySignature: vi.fn(),
  saveMySignature: vi.fn(),
}));

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const DONE = { ok: true as const, value: null };

function form(values: Record<string, string>, account = "signed-in") {
  const data = new FormData();
  data.set("page_account", account);
  data.set("shown_version", "v1");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMySignature).mockResolvedValue({
    ok: true,
    signature: { image_data_url: PNG, updated_at: "", version: "v1" },
  });
  vi.mocked(saveMySignature).mockResolvedValue(DONE);
  vi.mocked(deleteMySignature).mockResolvedValue(DONE);
});

it("saves a PNG picture, and nothing else", async () => {
  const save = (image: string) =>
    saveSignatureAction("gaa", SETUP_FORM_IDLE, form({ image }));
  for (const image of [
    "",
    "data:image/svg+xml;base64,PHN2Zz4=",
    `data:image/png;base64,${"A".repeat(342_000)}`,
  ]) {
    expect((await save(image)).status).toBe("error");
  }
  expect(saveMySignature).not.toHaveBeenCalled();
  expect((await save(PNG)).status).toBe("done");
  expect(saveMySignature).toHaveBeenCalledWith("tok-1", PNG);
});

it("reads the chosen file of a page without scripts", async () => {
  const save = (file: File) => {
    const data = form({ image: "" });
    data.set("file", file);
    return saveSignatureAction("gaa", SETUP_FORM_IDLE, data);
  };
  const bytes = Buffer.from("iVBORw0KGgo=", "base64");
  expect(
    (await save(new File([bytes], "a.jpg", { type: "image/jpeg" }))).status
  ).toBe("error");
  expect(
    (
      await save(
        new File([new Uint8Array(256_001)], "a.png", { type: "image/png" })
      )
    ).status
  ).toBe("error");
  expect(saveMySignature).not.toHaveBeenCalled();
  expect(
    (await save(new File([bytes], "a.png", { type: "image/png" }))).status
  ).toBe("done");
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

it("changes nothing when another tab saved a newer signature", async () => {
  const save = (values: Record<string, string>) =>
    saveSignatureAction(
      "gaa",
      SETUP_FORM_IDLE,
      form({ image: PNG, ...values })
    );
  const remove = (values: Record<string, string>) =>
    deleteSignatureAction(
      "gaa",
      SETUP_FORM_IDLE,
      form({ sure: "on", ...values })
    );
  // The page showed an older one, or none at all.
  for (const shown_version of ["v0", ""]) {
    expect((await save({ shown_version })).status).toBe("error");
    expect((await remove({ shown_version })).status).toBe("error");
  }
  vi.mocked(loadMySignature).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  expect((await save({})).status).toBe("error");
  expect((await remove({})).status).toBe("error");
  expect(saveMySignature).not.toHaveBeenCalled();
  expect(deleteMySignature).not.toHaveBeenCalled();

  vi.mocked(loadMySignature).mockResolvedValue({ ok: true, signature: null });
  expect((await save({ shown_version: "" })).status).toBe("done");
});
