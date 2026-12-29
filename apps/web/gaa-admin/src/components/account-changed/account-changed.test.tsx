import { CHECK_SIGN_IN_EVENT } from "@barrelsgd/admin-kit/lib/session-lock";
import { eregisterCreateRegisterObservation } from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountChangedError,
  accountClient,
  closeAccountChange,
  namedWriteHeaders,
  waitsForItsAccount,
} from "@/lib/page-account-client";
import { AccountChanged } from "./account-changed";

const ANN: SessionUserPublic = {
  email: "ann@example.com",
  full_name: "Ann Joseph",
  id: "11111111-1111-4111-8111-111111111111",
  is_active: true,
  is_superuser: false,
};
const REFUSED = {
  code: "account_changed",
  detail: "Not saved",
  signed_in: { email: "ben@example.com", name: "Ben Baptiste" },
};
const OBSERVATION = {
  body: {},
  kind: "SYNOP" as const,
  observed_at: "2026-12-24T12:00:00Z",
  station_id: "78958",
  station_name: "Maurice Bishop International Airport",
};

afterEach(() => {
  act(closeAccountChange);
  vi.unstubAllGlobals();
});

function answerWith(fetcher: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetcher);
  // Only a browser gives a request without a host the one of its page.
  vi.stubGlobal(
    "Request",
    class extends Request {
      constructor(url: string, init?: RequestInit) {
        super(new URL(url, "http://admin.test"), init);
      }
    }
  );
}

async function save(answer: Response, user = ANN) {
  const fetcher = vi.fn().mockResolvedValue(answer);
  answerWith(fetcher);
  const result = await act(() =>
    eregisterCreateRegisterObservation({
      body: OBSERVATION,
      client: accountClient(user),
      throwOnError: false,
    })
  );
  return { fetcher, result };
}

it("names the account of the page on the write", async () => {
  render(<AccountChanged />);
  const { fetcher } = await save(Response.json({}, { status: 201 }));

  const sent: Request = fetcher.mock.calls[0]?.[0];
  expect(sent.headers.get("x-page-account")).toBe(ANN.id);
  expect(new URL(sent.url).pathname).toBe("/api/v1/eregister/observations");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("says who opened the page and who is signed in now, until it is closed", async () => {
  render(<AccountChanged />);
  const { result } = await save(Response.json(REFUSED, { status: 412 }));

  expect(result.response?.status).toBe(412);
  const dialog = await screen.findByRole("alertdialog", {
    name: "Not done: Ben Baptiste is signed in now",
  });
  expect(dialog.textContent).toContain("Ann Joseph opened this page.");
  expect(dialog.textContent).toContain("What you typed is still here");
  expect(dialog.textContent).toContain(
    "Ask Ben Baptiste first: the next step signs Ben Baptiste out here, and can end the other staff apps on this computer too"
  );

  await userEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

it("tells two accounts of one name apart by their addresses", async () => {
  render(<AccountChanged />);
  await save(
    Response.json(
      {
        ...REFUSED,
        signed_in: { email: "ann2@example.com", name: "Ann Joseph" },
      },
      { status: 412 }
    )
  );

  expect(
    await screen.findByRole("alertdialog", {
      name: "Not done: ann2@example.com is signed in now",
    })
  ).toBeTruthy();
});

describe("the headers of a write through the backend rewrite", () => {
  const session = (userId: string) => () =>
    Promise.resolve({ csrfToken: "proof", userId });

  afterEach(async () => {
    window.history.pushState(null, "", "/");
    await namedWriteHeaders(ANN, session(ANN.id));
  });

  it("name the account of the page", async () => {
    expect(await namedWriteHeaders(ANN, session(ANN.id))).toEqual({
      "Content-Type": "application/json",
      "X-CSRF-Token": "proof",
      "x-page-account": ANN.id,
    });
    expect(waitsForItsAccount()).toBe(false);
  });

  it("are refused, without a name, when only another id is known", async () => {
    render(<AccountChanged />);
    await act(() =>
      expect(namedWriteHeaders(ANN, session("ben"))).rejects.toThrow(
        AccountChangedError
      )
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: "Not done: another person is signed in now",
    });
    expect(dialog.textContent).toContain("Are you somebody else?");
    expect(waitsForItsAccount()).toBe(true);
  });

  it("make the page that asked wait, not the one that is open by then", async () => {
    const asked = namedWriteHeaders(ANN, session("ben"));
    window.history.pushState(null, "", "/hr");
    await expect(asked).rejects.toThrow(AccountChangedError);
    expect(waitsForItsAccount()).toBe(false);
    window.history.pushState(null, "", "/");
    expect(waitsForItsAccount()).toBe(true);
  });

  it("do not end the wait of the open page when they are refused on another", async () => {
    let answer: (value: { csrfToken: string; userId: string }) => void = () =>
      undefined;
    const asked = namedWriteHeaders(
      ANN,
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    window.history.pushState(null, "", "/hr");
    await save(Response.json(REFUSED, { status: 412 }));
    expect(waitsForItsAccount()).toBe(true);
    answer({ csrfToken: "proof", userId: "ben" });
    await expect(asked).rejects.toThrow(AccountChangedError);
    expect(waitsForItsAccount()).toBe(true);
  });

  it("do not end a wait that began after they were asked for", async () => {
    let answer: (value: { csrfToken: string; userId: string }) => void = () =>
      undefined;
    const asked = namedWriteHeaders(
      ANN,
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    await expect(namedWriteHeaders(ANN, session("ben"))).rejects.toThrow();
    answer({ csrfToken: "proof", userId: ANN.id });
    await asked;
    expect(waitsForItsAccount()).toBe(true);
  });
});

it("stays silent on any other refusal", async () => {
  render(<AccountChanged />);
  await save(Response.json({ detail: "No" }, { status: 409 }));
  await save(Response.json({ detail: "Out of date" }, { status: 412 }));

  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("keeps the page where it is until a write goes through again", async () => {
  await save(Response.json({}, { status: 201 }));
  expect(waitsForItsAccount()).toBe(false);

  await save(Response.json(REFUSED, { status: 412 }));
  expect(waitsForItsAccount()).toBe(true);
  act(closeAccountChange);
  await save(Response.json({ detail: "Sign in" }, { status: 401 }));
  expect(waitsForItsAccount()).toBe(true);
  // What was typed left with its page, so another page waits for nobody.
  window.history.pushState({}, "", "/another-page");
  expect(waitsForItsAccount()).toBe(false);
  window.history.back();
  await waitFor(() => expect(waitsForItsAccount()).toBe(true));

  await save(Response.json({}, { status: 201 }));
  expect(waitsForItsAccount()).toBe(false);
});

describe("a write that is refused because the sign-in is locked or over", () => {
  const looked = vi.fn();
  beforeEach(() => {
    looked.mockClear();
    window.addEventListener(CHECK_SIGN_IN_EVENT, looked);
  });
  afterEach(async () => {
    window.removeEventListener(CHECK_SIGN_IN_EVENT, looked);
    await save(Response.json({}, { status: 201 }));
  });

  it("has the page look at its sign-in at once", async () => {
    const { result } = await save(Response.json({}, { status: 401 }));
    expect(result.response?.status).toBe(401);
    expect(looked).toHaveBeenCalledTimes(1);
  });

  it.each([201, 403, 422, 500])("does not for an answer %i", async (status) => {
    await save(Response.json({}, { status }));
    expect(looked).not.toHaveBeenCalled();
  });

  it("leaves a page alone that waits for its own person", async () => {
    await save(Response.json(REFUSED, { status: 412 }));
    await save(Response.json({}, { status: 401 }));
    expect(looked).not.toHaveBeenCalled();
  });
});

describe("a write that is still on its way", () => {
  const PLACE = "/";
  /** Sends a write now; the answer comes when it is called. */
  function send() {
    let answer: (response: Response) => void = () => undefined;
    answerWith(
      vi.fn().mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        })
      )
    );
    const done = eregisterCreateRegisterObservation({
      body: OBSERVATION,
      client: accountClient(ANN),
      throwOnError: false,
    });
    return async (response: Response) => {
      await act(async () => {
        // The call goes out a moment after it was asked for.
        await Promise.resolve();
        await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
        answer(response);
        await done;
      });
    };
  }

  afterEach(async () => {
    window.history.pushState(null, "", PLACE);
    await save(Response.json({}, { status: 201 }));
  });

  it("makes its own page wait and not the one that is open by then", async () => {
    const answer = send();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    window.history.pushState(null, "", "/hr");
    await answer(Response.json(REFUSED, { status: 412 }));
    expect(waitsForItsAccount()).toBe(false);
    window.history.pushState(null, "", PLACE);
    expect(waitsForItsAccount()).toBe(true);
  });

  it("does not end the wait of the open page when it was refused on another", async () => {
    window.history.pushState(null, "", "/month");
    const answer = send();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    window.history.pushState(null, "", PLACE);
    await save(Response.json(REFUSED, { status: 412 }));
    expect(waitsForItsAccount()).toBe(true);
    await answer(Response.json(REFUSED, { status: 412 }));
    expect(waitsForItsAccount()).toBe(true);
  });

  // The day of a review is in the query, and can change before or after the answer.
  it.each(["never", "before the answer", "after the answer"])(
    "asks to check the page before the step is done again (day changed: %s)",
    async (when) => {
      window.history.pushState(null, "", "/?day=14");
      render(<AccountChanged />);
      const answer = send();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      if (when === "before the answer") {
        window.history.pushState(null, "", "/?day=15");
      }
      await answer(Response.json(REFUSED, { status: 412 }));
      if (when === "after the answer") {
        act(() => window.history.pushState(null, "", "/?day=15"));
      }

      const dialog = await screen.findByRole("alertdialog");
      expect(dialog.textContent).toContain(
        "check first that the page shows what your step was for"
      );
      expect(dialog.textContent).toContain(
        "still here if you have not gone to another day or page since"
      );
      expect(dialog.textContent).not.toContain("press the button again");
    }
  );

  it("does not end a wait that began after it went out", async () => {
    const answer = send();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await save(Response.json(REFUSED, { status: 412 }));
    await answer(Response.json({}, { status: 201 }));
    expect(waitsForItsAccount()).toBe(true);
  });
});

it("lets any other page of the tab go to the sign-in page", async () => {
  await save(Response.json(REFUSED, { status: 412 }));
  expect(waitsForItsAccount()).toBe(true);

  window.history.pushState(null, "", "/hr");
  expect(waitsForItsAccount()).toBe(false);

  window.history.pushState(null, "", "/");
  await save(Response.json({}, { status: 201 }));
  expect(waitsForItsAccount()).toBe(false);
});
