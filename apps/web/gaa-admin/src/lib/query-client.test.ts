import { ResponseError } from "@barrelsgd/api-client";
import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ signOut: vi.fn() }));
vi.mock("sonner", () => ({ toast: { dismiss: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { signOut } from "@/lib/auth";
import { queryClient, SAYS_LOST_ITSELF } from "./query-client";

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
  function setOnline(online: boolean) {
    vi.stubGlobal("navigator", { onLine: online });
    onlineManager.setOnline(online);
  }

  it("fails at once, says that nothing was sent, and sends nothing later", async () => {
    // As the page does: this is what resumes held mutations on "online".
    queryClient.mount();
    const send = vi.fn().mockResolvedValue("sent");
    const press = new MutationObserver(queryClient, { mutationFn: send });
    setOnline(false);
    press.mutate(undefined).catch(() => undefined);
    await vi.waitFor(() =>
      expect(press.getCurrentResult()).toMatchObject({
        isPaused: false,
        status: "error",
      })
    );
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Nothing was sent"),
      expect.anything()
    );

    setOnline(true);
    await queryClient.resumePausedMutations();
    expect(send).not.toHaveBeenCalled();

    // Only a new press sends, and it takes the message away.
    expect(toast.dismiss).not.toHaveBeenCalled();
    await expect(press.mutate(undefined)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith("lost-connection");
    queryClient.unmount();
  });

  it("sends when the browser called itself offline from the start", async () => {
    // No "offline" event ever came: the network was never seen to go.
    vi.stubGlobal("navigator", { onLine: false });
    const send = vi.fn().mockResolvedValue("sent");
    const press = new MutationObserver(queryClient, { mutationFn: send });
    await expect(press.mutate(undefined)).resolves.toBe("sent");
  });

  it("leaves the words to a page that has its own", async () => {
    const press = new MutationObserver(queryClient, {
      meta: SAYS_LOST_ITSELF,
      mutationFn: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    await expect(press.mutate(undefined)).rejects.toThrow("Failed to fetch");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not claim that when the answer was lost, and never tries twice", async () => {
    setOnline(true);
    const send = vi.fn(() => {
      setOnline(false);
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    const press = new MutationObserver(queryClient, { mutationFn: send });
    await expect(press.mutate(undefined)).rejects.toThrow("Failed to fetch");
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("It may or may not have arrived."),
      expect.anything()
    );
    setOnline(true);
    await queryClient.resumePausedMutations();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
