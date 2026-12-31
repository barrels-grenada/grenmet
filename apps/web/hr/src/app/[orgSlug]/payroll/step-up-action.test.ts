import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmStepUp } from "@/lib/hr-step-up";
import { confirmPayStepUpAction } from "./step-up-action";

class Redirect extends Error {
  to: string;

  constructor(to: string) {
    super(to);
    this.to = to;
  }
}

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "next-action": "abc" })),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/hr-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-step-up")>()),
  confirmStepUp: vi.fn(),
}));

function form(code: string) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  data.set("code", code);
  return data;
}

async function destination(
  orgSlug: string,
  section: string,
  data: FormData
): Promise<string> {
  try {
    await confirmPayStepUpAction(orgSlug, section, data);
  } catch (error) {
    if (error instanceof Redirect) {
      return error.to;
    }
    throw error;
  }
  throw new Error("no redirect");
}

beforeEach(() => vi.mocked(confirmStepUp).mockReset());

describe("confirmPayStepUpAction", () => {
  it("sends a right code to the API and returns to the screen to read again", async () => {
    vi.mocked(confirmStepUp).mockResolvedValue("verified");
    expect(await destination("gaa", "rates", form("123 456"))).toBe(
      "/gaa/payroll/rates"
    );
    expect(confirmStepUp).toHaveBeenCalledWith("tok-1", "123456", "view_pay");
  });

  it("comes back with a fixed notice when the code is refused", async () => {
    vi.mocked(confirmStepUp).mockResolvedValue("wrong-code");
    expect(await destination("gaa", "tables", form("000000"))).toBe(
      "/gaa/payroll/tables?step_up=wrong-code"
    );
  });

  it.each(["somebody-else", ""])(
    "never sends a code from a page opened for %j",
    async (account) => {
      const data = form("123456");
      data.set("page_account", account);
      expect(await destination("gaa", "rates", data)).toBe(
        "/auth/not-done?back=%2Fgaa%2Fpayroll%2Frates"
      );
      expect(confirmStepUp).not.toHaveBeenCalled();
    }
  );

  it("never sends a code that is not six digits", async () => {
    expect(await destination("gaa", "rates", form("12ab"))).toBe(
      "/gaa/payroll/rates?step_up=malformed"
    );
    expect(confirmStepUp).not.toHaveBeenCalled();
  });

  it.each([
    ["//evil.example", "rates"],
    ["gaa/../x", "rates"],
    ["gaa", "../../x"],
    ["gaa", "export-settings"],
  ])("never redirects to a path built from %s %s", async (slug, section) => {
    expect(await destination(slug, section, form("123456"))).toBe("/");
    expect(confirmStepUp).not.toHaveBeenCalled();
  });
});
