import { ResponseError } from "@barrelsgd/api-client";
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import {
  MutationObserver,
  onlineManager,
  QueryObserver,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ signOut: vi.fn() }));
const page = vi.hoisted(() => ({ location: { pathname: "/" } }));
vi.mock("sonner", () => ({ toast: { dismiss: vi.fn(), error: vi.fn() } }));

import { CHECK_SIGN_IN_EVENT } from "@barrelsgd/admin-kit/lib/session-lock";
import { toast } from "sonner";
import { signOut } from "@/lib/auth";
import { waitForAccount } from "./page-account-client";
import { queryClient } from "./query-client";

beforeEach(() => {
  page.location.pathname = "/";
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: page.location })
  );
  waitForAccount(false);
});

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

it("reads nothing again by itself when the connection returns", async () => {
  const queryFn = vi.fn(() => Promise.resolve("read"));
  const observer = new QueryObserver(queryClient, {
    queryFn,
    queryKey: ["desk"],
    staleTime: 0,
  });
  const stop = observer.subscribe(() => undefined);
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("read"));
  queryClient.mount();

  onlineManager.setOnline(false);
  onlineManager.setOnline(true);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(queryFn).toHaveBeenCalledTimes(1);
  queryClient.unmount();
  stop();
});

it("finishes a read that waited for the connection", async () => {
  onlineManager.setOnline(false);
  queryClient.mount();
  const waiting = queryClient.fetchQuery({
    queryFn: () => Promise.resolve("read"),
    queryKey: ["asked"],
  });

  onlineManager.setOnline(true);

  await expect(waiting).resolves.toBe("read");
  queryClient.unmount();
});

it("stays on a page that waits for its person to sign in again", async () => {
  waitForAccount(true);
  const error = { status: 401 };
  await expect(
    queryClient.fetchQuery({
      queryKey: ["bell"],
      queryFn: () => Promise.reject(error),
      retry: false,
    })
  ).rejects.toBe(error);
  expect(signOut).not.toHaveBeenCalled();
});

it("says once why a read of another account's page was refused, and asks once", async () => {
  const read = vi.fn(() =>
    Promise.reject({ data: { detail: "Not loaded: Ben" }, status: 412 })
  );
  await expect(
    queryClient.fetchQuery({
      queryFn: read,
      queryKey: ["profile"],
      retry: queryClient.getDefaultOptions().queries?.retry,
    })
  ).rejects.toMatchObject({ status: 412 });
  expect(read).toHaveBeenCalledOnce();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(
    "Not loaded: Ben",
    expect.objectContaining({ id: "other-account" })
  );
  expect(signOut).not.toHaveBeenCalled();
});

describe("a page of another account", () => {
  const REFUSED = { data: { detail: "Not done: Ben" }, status: 412 };
  const change = (answer: () => Promise<unknown>) =>
    new MutationObserver(queryClient, { mutationFn: answer })
      .mutate(undefined)
      .catch(() => undefined);
  /** What the bell asks by itself while nobody is signed in. */
  const poll = () =>
    queryClient
      .fetchQuery({
        queryFn: () => Promise.reject({ status: 401 }),
        queryKey: ["bell"],
        retry: false,
      })
      .catch(() => undefined);

  it("is kept after a refused change until a change goes through", async () => {
    await change(() => Promise.reject(REFUSED));
    await poll();
    expect(signOut).not.toHaveBeenCalled();
    await change(() => Promise.resolve("saved"));
    await poll();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("is kept after a refused read", async () => {
    await queryClient
      .fetchQuery({
        queryFn: () => Promise.reject(REFUSED),
        queryKey: ["profile"],
        retry: false,
      })
      .catch(() => undefined);
    await poll();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("is kept when an older change is answered after the refusal", async () => {
    let answer: (value: string) => void = () => undefined;
    const older = change(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    await change(() => Promise.reject(REFUSED));
    answer("saved");
    await older;
    await poll();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("does not hold the page that is open when the answer comes later", async () => {
    let refuse: (reason: unknown) => void = () => undefined;
    const send = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        })
    );
    const asked = change(send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    page.location.pathname = "/elsewhere";
    refuse(REFUSED);
    await asked;
    await poll();
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe("a press without signal", () => {
  function setSignal(online: boolean) {
    vi.stubGlobal("navigator", { onLine: online });
    onlineManager.setOnline(online);
  }

  it("fails at once, says so, and is never sent later", async () => {
    // As the page does: this is what resumes held mutations on "online".
    queryClient.mount();
    const send = vi.fn().mockResolvedValue("sent");
    const press = new MutationObserver(queryClient, { mutationFn: send });
    setSignal(false);
    press.mutate(undefined).catch(() => undefined);
    await vi.waitFor(() =>
      expect(press.getCurrentResult()).toMatchObject({
        isPaused: false,
        status: "error",
      })
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(NOT_SENT, expect.anything());

    setSignal(true);
    await queryClient.resumePausedMutations();
    expect(send).not.toHaveBeenCalled();

    // Only a new press sends.
    await expect(press.mutate(undefined)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    queryClient.unmount();
  });

  it("takes the message away when the next press leaves, also when its answer is lost", async () => {
    setSignal(false);
    const refused = new MutationObserver(queryClient, { mutationFn: vi.fn() });
    await expect(refused.mutate(undefined)).rejects.toThrow("You are offline.");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).not.toHaveBeenCalled();

    setSignal(true);
    const send = vi.fn(() => {
      // Gone before the call leaves, not only when an answer comes.
      expect(toast.dismiss).toHaveBeenCalledWith("not-sent");
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    const next = new MutationObserver(queryClient, { mutationFn: send });
    await expect(next.mutate(undefined)).rejects.toThrow("Failed to fetch");
    expect(send).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("keeps the message when an older press succeeds after the refused one", async () => {
    let answer: (value: string) => void = () => undefined;
    const send = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        })
    );
    const older = new MutationObserver(queryClient, {
      mutationFn: send,
    }).mutate(undefined);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    vi.mocked(toast.dismiss).mockClear();

    setSignal(false);
    const refused = new MutationObserver(queryClient, { mutationFn: vi.fn() });
    await expect(refused.mutate(undefined)).rejects.toThrow("You are offline.");
    answer("saved");
    await expect(older).resolves.toBe("saved");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it("refuses only the second of two calls when the signal goes in between", async () => {
    const first = vi.fn(() => {
      setSignal(false);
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

it("leaves a refused call to the page's own sign-in watch", async () => {
  const looked = vi.fn((event: Event) => event.preventDefault());
  window.addEventListener(CHECK_SIGN_IN_EVENT, looked);
  await queryClient
    .fetchQuery({
      queryFn: () => Promise.reject({ status: 401 }),
      queryKey: ["locked"],
    })
    .catch(() => undefined);
  expect(looked).toHaveBeenCalledTimes(1);
  expect(signOut).not.toHaveBeenCalled();
});
