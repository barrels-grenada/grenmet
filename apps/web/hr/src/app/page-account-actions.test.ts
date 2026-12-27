import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_ACCOUNT_FIELD } from "@/lib/page-account";

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "next-action": "abc" })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "ben@example.com",
    name: "Ben Example",
    userId: "ben",
  })),
}));

// Answer with a redirect, not with a state: tested in their own files.
const REDIRECTS = [
  "[orgSlug]/payroll/step-up-action.ts",
  "passkey-step-up-actions.ts",
];

type Action = (...args: unknown[]) => Promise<Record<string, unknown>>;

const files = readdirSync(import.meta.dirname, {
  recursive: true,
  encoding: "utf8",
}).filter(
  (file) =>
    file.endsWith(".ts") &&
    !file.endsWith(".test.ts") &&
    readFileSync(path.join(import.meta.dirname, file), "utf8").startsWith(
      '"use server"'
    )
);

const actions = (
  await Promise.all(
    files
      .filter((file) => !REDIRECTS.includes(file))
      .map(async (file) =>
        Object.entries(
          (await import(path.join(import.meta.dirname, file))) as Record<
            string,
            Action
          >
        )
      )
  )
).flat();

function send(action: Action, data: FormData) {
  // Before the state and the form come the values bound by the page.
  const bound = Array.from({ length: action.length - 2 }, () => "gaa");
  return action(...bound, { message: "", status: "idle" }, data);
}

const request = vi.fn(() => Promise.reject(new Error("no request expected")));

beforeEach(() => {
  request.mockClear();
  vi.stubGlobal("fetch", request);
});

describe("server actions", () => {
  it("are found", () => {
    expect(files).toEqual(expect.arrayContaining(REDIRECTS));
    expect(actions.length).toBeGreaterThan(30);
  });

  it.each(actions)(
    "%s asks the API nothing for another account's page",
    async (_name, action) => {
      const data = new FormData();
      data.set(PAGE_ACCOUNT_FIELD, "ana");
      const state = await send(action, data);
      expect(state.status).toBe("error");
      expect(state.message).toContain("Ben Example is signed in now");
      expect(request).not.toHaveBeenCalled();
    }
  );

  it.each(actions)(
    "%s asks for a reload when no account is named",
    async (_name, action) => {
      const state = await send(action, new FormData());
      expect(state.status).toBe("error");
      expect(state.message).toContain("reload the page");
      expect(request).not.toHaveBeenCalled();
    }
  );
});
