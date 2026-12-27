import { beforeEach, describe, expect, it, vi } from "vitest";
import { READ_SIGN_FILE_LIMIT_BYTES } from "@/lib/body-limit";
import {
  loadReadSignDocument,
  publishReadSign,
  remindReadSign,
  withdrawReadSign,
} from "@/lib/hr-read-sign";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { PUBLISH_IDLE } from "@/lib/read-sign-state";
import {
  publishReadSignAction,
  remindReadSignAction,
  withdrawReadSignAction,
} from "./actions";

const redirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`redirect ${path}`);
  })
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-read-sign", () => ({
  loadReadSignDocument: vi.fn(),
  publishReadSign: vi.fn(),
  remindReadSign: vi.fn(),
  withdrawReadSign: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const ID = "33333333-3333-4333-8333-333333333333";
const IDLE = { status: "idle" as const, message: "" };
const PDF = new File(["%PDF-1.4"], "procedure.pdf", {
  type: "application/pdf",
});

function form(
  values: Record<string, string> = {},
  file: File | null = PDF,
  departments: string[] = ["ops"]
) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries({
    change_note: "",
    due_on: "2027-02-01",
    title: "Ramp procedure",
    ...values,
  })) {
    data.set(key, value);
  }
  if (file) {
    data.set("file", file);
  }
  for (const id of departments) {
    data.append("department_ids", id);
  }
  return data;
}

const sendPublishReadSign = (
  org: string,
  id: string | null,
  previous: Parameters<typeof publishReadSignAction>[0],
  data = new FormData()
) => {
  data.set("page_account", "signed-in");
  data.set("org_slug", org);
  data.set("document_id", id ?? "");
  return publishReadSignAction(previous, data);
};

const sendRemindReadSign = (
  org: string,
  id: string | null,
  previous: Parameters<typeof remindReadSignAction>[0],
  data = new FormData()
) => {
  data.set("page_account", "signed-in");
  data.set("org_slug", org);
  data.set("document_id", id ?? "");
  return remindReadSignAction(previous, data);
};

const sendWithdrawReadSign = (
  org: string,
  id: string | null,
  previous: Parameters<typeof withdrawReadSignAction>[0],
  data = new FormData()
) => {
  data.set("page_account", "signed-in");
  data.set("org_slug", org);
  data.set("document_id", id ?? "");
  return withdrawReadSignAction(previous, data);
};

/** The document as the API answers it, in this organisation. */
function documentIn(organisationId: string) {
  vi.mocked(loadReadSignDocument).mockResolvedValue({
    ok: true,
    value: { id: ID, organisation_id: organisationId } as never,
  });
}

beforeEach(() => {
  documentIn(ORG.id);
  redirect.mockClear();
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(publishReadSign)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: { id: ID } as never,
    });
  vi.mocked(remindReadSign).mockReset();
  vi.mocked(withdrawReadSign).mockReset();
});

describe("publishReadSignAction", () => {
  it("sends the file with the checked organisation and opens the document", async () => {
    await expect(
      sendPublishReadSign("gaa", null, PUBLISH_IDLE, form())
    ).rejects.toThrow(`redirect /gaa/read-and-sign/${ID}`);
    const [token, body, documentId] =
      vi.mocked(publishReadSign).mock.calls[0] ?? [];
    expect([token, documentId]).toEqual(["tok-1", undefined]);
    expect(body?.get("organisation_id")).toBe("org-1");
    expect(body?.getAll("department_ids")).toEqual(["ops"]);
    expect(body?.get("everyone")).toBe("false");
    expect(body?.has("change_note")).toBe(false);
  });

  it("asks everybody without naming departments", async () => {
    await expect(
      sendPublishReadSign(
        "gaa",
        ID,
        PUBLISH_IDLE,
        form({ everyone: "on" }, PDF, [])
      )
    ).rejects.toThrow("redirect");
    const [, body, documentId] = vi.mocked(publishReadSign).mock.calls[0] ?? [];
    expect(documentId).toBe(ID);
    expect(body?.has("department_ids")).toBe(false);
    expect(body?.has("title")).toBe(false);
  });

  it("keeps what was typed when the form is not complete", async () => {
    const large = new File(
      [new Uint8Array(READ_SIGN_FILE_LIMIT_BYTES + 1)],
      "large.pdf"
    );
    const refused = [
      form({ title: "" }),
      form({}, null),
      form({}, large),
      form({ due_on: "" }),
      form({}, PDF, []),
      form({ everyone: "on" }),
    ];
    for (const data of refused) {
      const state = await sendPublishReadSign("gaa", null, PUBLISH_IDLE, data);
      expect(state.status).toBe("error");
      expect(state.values.title).toBe(data.get("title"));
    }
    expect(publishReadSign).not.toHaveBeenCalled();
  });

  it("shows the API's refusal", async () => {
    vi.mocked(publishReadSign).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "You cannot ask this department",
    });
    const state = await sendPublishReadSign("gaa", null, PUBLISH_IDLE, form());
    expect(state.message).toBe("You cannot ask this department");
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("an upload without an answer", () => {
  it("sends the person to the list before a second try", async () => {
    vi.mocked(publishReadSign).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await sendPublishReadSign("gaa", null, PUBLISH_IDLE, form());
    expect(state.message).toContain("before you try again");
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("reminders and withdrawal", () => {
  it.each([
    [{ reminded: 2, waiting: 3 }, "2 people were reminded."],
    [{ reminded: 1, waiting: 1 }, "1 person was reminded."],
    [
      { reminded: 0, waiting: 2 },
      "No reminder was sent. A person gets one at most every 20 hours, and none when HR has switched this message off.",
    ],
    [{ reminded: 0, waiting: 0 }, "Everybody you can remind has confirmed it."],
  ])("says what %o means", async (value, message) => {
    vi.mocked(remindReadSign).mockResolvedValue({ ok: true, value });
    expect(await sendRemindReadSign("gaa", ID, IDLE)).toEqual({
      status: "done",
      message,
    });
  });

  it("withdraws only after the box is ticked", async () => {
    const without = await sendWithdrawReadSign("gaa", ID, IDLE, new FormData());
    expect(without.status).toBe("error");
    expect(withdrawReadSign).not.toHaveBeenCalled();
    vi.mocked(withdrawReadSign).mockResolvedValue({
      ok: true,
      value: { id: ID } as never,
    });
    const data = new FormData();
    data.set("page_account", "signed-in");
    data.set("sure", "on");
    expect((await sendWithdrawReadSign("gaa", ID, IDLE, data)).status).toBe(
      "done"
    );
  });
});

describe("a document of another organisation of the same person", () => {
  it.each([
    ["another organisation", () => documentIn("org-2"), "could not find"],
    [
      "no access",
      () =>
        vi
          .mocked(loadReadSignDocument)
          .mockResolvedValue({ ok: false, reason: "not-granted" }),
      "could not find",
    ],
    [
      "a failed check",
      () =>
        vi
          .mocked(loadReadSignDocument)
          .mockResolvedValue({ ok: false, reason: "unavailable" }),
      "Try again",
    ],
  ])("is left alone: %s", async (_name, arrange, message) => {
    arrange();
    const sure = new FormData();
    sure.set("sure", "on");
    const states = [
      await sendPublishReadSign("gaa", ID, PUBLISH_IDLE, form()),
      await sendRemindReadSign("gaa", ID, IDLE),
      await sendWithdrawReadSign("gaa", ID, IDLE, sure),
    ];
    for (const state of states) {
      expect(state.status).toBe("error");
      expect(state.message).toContain(message);
    }
    for (const change of [publishReadSign, remindReadSign, withdrawReadSign]) {
      expect(change).not.toHaveBeenCalled();
    }
  });
});
