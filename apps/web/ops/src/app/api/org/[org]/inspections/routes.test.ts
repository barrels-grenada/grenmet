import { beforeEach, describe, expect, it, vi } from "vitest";

const recordAnswer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "tok", userId: "u-me" }),
}));
vi.mock("@/lib/inspections/data", () => ({
  NOT_YOURS_PLAIN: "Enter it again.",
  recordAnswer,
}));

import { POST } from "./[id]/answer/route";

const FIELDS = {
  answer: "value",
  criterion: "friction",
  note: "By the <gate>",
  request: "00000000-0000-4000-8000-0000000000aa",
  seen: "k-ann",
  value: "0.61",
  writer: "u-me",
};

function send(json: boolean, fields: Record<string, string> = FIELDS) {
  const headers = {
    host: "ops.test",
    origin: "https://ops.test",
    "x-forwarded-proto": "https",
    ...(json ? { "content-type": "application/json" } : {}),
  };
  const body = json ? JSON.stringify(fields) : new URLSearchParams(fields);
  return POST(
    new Request("https://ops.test/api/org/gaa/inspections/ins_1/answer", {
      body,
      headers,
      method: "POST",
    }),
    { params: Promise.resolve({ id: "ins_1", org: "gaa" }) }
  );
}

describe("a refused answer", () => {
  beforeEach(() => {
    recordAnswer.mockResolvedValue({
      again: {
        answer: { client_key: "k-ben" },
        now: [{ label: "Friction", text: "Not checked\nToo wet" }],
      },
      kind: "conflict",
      message: "It is shown above.",
    });
  });

  it("shows both answers without scripts, and that nothing was saved", async () => {
    const response = await send(false);
    expect(response.status).toBe(409);
    const page = await response.text();
    for (const words of [
      "This was not saved",
      "Enter it again.",
      "Too wet",
      "0.61",
      "By the &lt;gate&gt;",
      'href="/gaa/inspections/ins_1"',
    ]) {
      expect(page).toContain(words);
    }
    expect(page).not.toContain("shown above");
    expect(page).not.toContain("What you chose");
  });

  it.each([
    ["pass", "In order"],
    ["not_checked", "Not checked"],
    ["choice:Wet <patches>", "Wet &lt;patches&gt;"],
  ])("shows the button %s that was pressed", async (answer, words) => {
    const { value: _none, ...fields } = FIELDS;
    const response = await send(false, { ...fields, answer });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain(
      `What you chose<textarea readonly rows="4">\n${words}</textarea>`
    );
  });

  it("shows how serious the fault was said to be", async () => {
    const fault = { ...FIELDS, answer: "fail", severity: "high" };
    const page = await (await send(false, fault)).text();
    expect(page).toContain(
      'How serious<textarea readonly rows="4">\nHigh</textarea>'
    );
    // Without scripts the empty choice goes along with every answer.
    const none = await send(false, { ...FIELDS, severity: "" });
    expect(await none.text()).not.toContain("How serious");
  });

  it("gives a script the other answer to show in place", async () => {
    const response = await send(true);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      again: { answer: { client_key: "k-ben" } },
      message: "It is shown above.",
    });
  });

  it("goes back to the page after a plain save, and leaves a script no notice", async () => {
    recordAnswer.mockResolvedValue({ kind: "ok", message: "Saved" });
    expect((await send(false)).status).toBe(303);
    const saved = await send(true);
    expect(saved.headers.get("set-cookie")).toBeNull();
  });
});
