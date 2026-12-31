import { beforeEach, expect, it, vi } from "vitest";
import { confirmStepUp } from "@/lib/hr-step-up";
import { writeWithCode } from "./job-roles-write";

vi.mock("@/lib/hr-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-step-up")>()),
  confirmStepUp: vi.fn(),
}));

const NEEDS = /needs a current code/u;
const CONSOLE = /admin console/u;
const WRONG = /not right or has expired/u;

function form(code?: string) {
  const data = new FormData();
  if (code !== undefined) data.set("code", code);
  return data;
}

beforeEach(() => {
  vi.mocked(confirmStepUp).mockReset().mockResolvedValue("verified");
});

it("checks a typed code before it writes", async () => {
  const write = vi.fn(async () => ({ ok: true, value: "saved" }) as const);
  await expect(
    writeWithCode("tok", form("123 456"), "list", write)
  ).resolves.toEqual({ ok: true, value: "saved" });
  expect(confirmStepUp).toHaveBeenCalledExactlyOnceWith(
    "tok",
    "123456",
    "other_admin"
  );
});

it.each(["12", "123456"])(
  "writes nothing with a bad code (%s)",
  async (code) => {
    vi.mocked(confirmStepUp).mockResolvedValue("wrong-code");
    const write = vi.fn();
    const result = await writeWithCode("tok", form(code), "list", write);
    expect(result.ok).toBe(false);
    expect(write).not.toHaveBeenCalled();
    if (code.length === 6) {
      expect(result).toMatchObject({ message: expect.stringMatching(WRONG) });
    }
  }
);

it("asks for a code only when the API wants one, and never twice", async () => {
  const write = vi.fn(async () => ({ ok: false, reason: "step-up" }) as const);
  await expect(
    writeWithCode("tok", form(" "), "list", write)
  ).resolves.toMatchObject({ message: expect.stringMatching(NEEDS) });
  expect(confirmStepUp).not.toHaveBeenCalled();
  // A fresh code was just accepted: this role belongs to the console.
  await expect(
    writeWithCode("tok", form("123456"), "list", write)
  ).resolves.toMatchObject({ message: expect.stringMatching(CONSOLE) });
});

it("has the page read again when it is out of date or nobody knows what was saved", async () => {
  await expect(
    writeWithCode("tok", form(), "list", async () => ({
      message: "Changed since.",
      ok: false,
      reason: "stale",
    }))
  ).resolves.toEqual({ message: "Changed since.", ok: false, stale: true });
  await expect(
    writeWithCode("tok", form(), "list", async () => ({
      ok: false,
      reason: "unavailable",
    }))
  ).resolves.toMatchObject({
    message: expect.stringContaining("could not tell whether"),
    ok: false,
    stale: true,
  });
});
