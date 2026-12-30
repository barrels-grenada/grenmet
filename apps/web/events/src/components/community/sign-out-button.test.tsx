import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignOutButton } from "./sign-out-button";

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const STILL_SIGNED_IN = /may still be signed in/u;
const OTHER_PERSON = /Nobody was signed out/u;
const BUTTON = { name: "Sign out" };

beforeEach(() => {
  replace.mockReset();
});

describe("SignOutButton", () => {
  it("posts to the logout route then returns home", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SignOutButton account="ada" />);

    fireEvent.click(screen.getByRole("button", BUTTON));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    const [path, options] = fetchMock.mock.calls[0] ?? [];
    expect(path).toBe("/auth/logout");
    expect(options.method).toBe("POST");
    expect(options.body.get("account")).toBe("ada");
  });

  it("says so when somebody else is signed in now", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 409 }))
    );
    render(<SignOutButton account="ada" />);

    fireEvent.click(screen.getByRole("button", BUTTON));

    expect(await screen.findByRole("alert")).toHaveTextContent(OTHER_PERSON);
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    ["no answer arrives", () => Promise.reject(new TypeError("Failed"))],
    [
      "the server refuses",
      () => Promise.resolve(Response.json({}, { status: 500 })),
    ],
  ])("says that you may still be signed in when %s", async (_case, answer) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    render(<SignOutButton />);

    fireEvent.click(screen.getByRole("button", BUTTON));

    expect(await screen.findByRole("alert")).toHaveTextContent(STILL_SIGNED_IN);
    expect(screen.getByRole("button", BUTTON)).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();
  });
});
