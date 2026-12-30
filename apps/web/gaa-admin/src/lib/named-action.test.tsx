import type { SessionUserPublic } from "@barrelsgd/auth";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  closeAccountChange,
  useNamedAction,
  waitForAccount,
  waitsForItsAccount,
} from "./page-account-client";

const ANN: SessionUserPublic = {
  email: "ann@example.com",
  full_name: "Ann Joseph",
  id: "11111111-1111-4111-8111-111111111111",
  is_active: true,
  is_superuser: false,
};
const OTHER = {
  error: "Not saved",
  signedIn: { email: "ben@example.com", name: "Ben Baptiste" },
};

vi.mock("@barrelsgd/auth", async (original) => ({
  ...(await original<typeof import("@barrelsgd/auth")>()),
  useSessionUser: () => ANN,
}));

afterEach(() => {
  window.history.pushState(null, "", "/");
  act(closeAccountChange);
  waitForAccount(false);
});

/** Starts the action now; its answer comes when it is called. */
function send() {
  const { result } = renderHook(() => useNamedAction());
  let answer: (outcome: object) => void = () => undefined;
  const action = vi.fn(
    () =>
      new Promise<object>((resolve) => {
        answer = resolve;
      })
  );
  const done = result.current(action);
  expect(action).toHaveBeenCalledWith(ANN.id);
  return (outcome: object) =>
    act(async () => {
      answer(outcome);
      await done;
    });
}

it("waits from a refusal until an action goes through again", async () => {
  await send()(OTHER);
  expect(waitsForItsAccount()).toBe(true);
  await send()({ error: "The API is away" });
  expect(waitsForItsAccount()).toBe(true);
  await send()({ ok: true });
  expect(waitsForItsAccount()).toBe(false);
});

it("makes its own page wait and not the one that is open by then", async () => {
  const answer = send();
  window.history.pushState(null, "", "/hr");
  await answer(OTHER);
  expect(waitsForItsAccount()).toBe(false);
  window.history.pushState(null, "", "/");
  expect(waitsForItsAccount()).toBe(true);
});

it("does not end a wait that began after it went out", async () => {
  const answer = send();
  await send()(OTHER);
  await answer({ ok: true });
  expect(waitsForItsAccount()).toBe(true);
});
