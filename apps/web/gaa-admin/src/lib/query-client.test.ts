import { ResponseError } from "@barrelsgd/api-client";
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ signOut: vi.fn() }));
vi.mock("sonner", () => ({ toast: { dismiss: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { signOut } from "@/lib/auth";
import { queryClient } from "./query-client";

afterEach(() => {
  queryClient.clear();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  ["Invalid token", true],
  ["Insufficient permission", false],
])("handles Kubb's 403 payload: %s", async (detail, shouldSignOut) => {
  const error = new ResponseError({
    data: { detail },
    status: 403,
    statusText: "Forbidden",
    request: new Request("https://api.test"),
    response: new Response(null, { status: 403 }),
  });
  await expect(
    queryClient.fetchQuery({
      queryKey: [detail],
      queryFn: () => Promise.reject(error),
      retry: false,
    })
  ).rejects.toBe(error);
  expect(signOut).toHaveBeenCalledTimes(shouldSignOut ? 1 : 0);
});

describe("a press without signal", () => {
  it("fails at once, says so, and is never sent later", async () => {
    // As the page does: this is what resumes held mutations on "online".
    queryClient.mount();
    const send = vi.fn().mockResolvedValue("sent");
    const press = new MutationObserver(queryClient, { mutationFn: send });
    onlineManager.setOnline(false);
    press.mutate(undefined).catch(() => undefined);
    await vi.waitFor(() =>
      expect(press.getCurrentResult()).toMatchObject({
        isPaused: false,
        status: "error",
      })
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(NOT_SENT, expect.anything());

    onlineManager.setOnline(true);
    await queryClient.resumePausedMutations();
    expect(send).not.toHaveBeenCalled();

    // Only a new press sends, and it takes the message away.
    expect(toast.dismiss).not.toHaveBeenCalled();
    await expect(press.mutate(undefined)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith("not-sent");
    queryClient.unmount();
  });

  it("refuses only the second of two calls when the signal goes in between", async () => {
    const first = vi.fn(() => {
      onlineManager.setOnline(false);
      return Promise.resolve("first");
    });
    const second = vi.fn();
    await new MutationObserver(queryClient, { mutationFn: first }).mutate(
      undefined
    );
    expect(toast.error).not.toHaveBeenCalled();
    await expect(
      new MutationObserver(queryClient, { mutationFn: second }).mutate(
        undefined
      )
    ).rejects.toThrow("You are offline.");
    expect(second).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(NOT_SENT, expect.anything());
  });

  it("sends when the browser called itself offline from the start", async () => {
    // No "offline" event ever came: the network was never seen to go.
    vi.stubGlobal("navigator", { onLine: false });
    const send = vi.fn().mockResolvedValue("sent");
    const press = new MutationObserver(queryClient, { mutationFn: send });
    await expect(press.mutate(undefined)).resolves.toBe("sent");
  });

  it("leaves a call that left and got no answer to the page", async () => {
    const send = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const press = new MutationObserver(queryClient, { mutationFn: send });
    await expect(press.mutate(undefined)).rejects.toThrow("Failed to fetch");
    expect(toast.error).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
