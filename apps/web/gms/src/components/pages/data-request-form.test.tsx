import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataRequestForm } from "@/components/pages/data-request-form";

const CONSENT_LABEL = /I agree to the conditions/u;

const SIGNED_IN = {
  signedIn: true,
  accountId: "ada",
  name: "Ada Researcher",
  email: "ada@example.test",
};

/** `/auth/me` answers `me`; every other call goes to `other`. */
function stubFetch(me: unknown, other = vi.fn()) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    url === "/auth/me" ? Promise.resolve(Response.json(me)) : other(url, init)
  );
  vi.stubGlobal("fetch", fetchMock);
  return other;
}

async function renderSignedIn(other = vi.fn()) {
  stubFetch(SIGNED_IN, other);
  render(<DataRequestForm />);
  await screen.findByLabelText("Name");
}

async function stubSignOut(answer: Response) {
  const other = vi.fn().mockResolvedValue(answer);
  await renderSignedIn(other);
  return other;
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Organisation"), "University");
  await user.type(
    screen.getByLabelText("Purpose of the request"),
    "Rainfall trends for a flood study."
  );
  await user.click(screen.getByLabelText("Rainfall"));
  await user.type(screen.getByLabelText("Stations or area"), "TGPY airport");
  await user.type(screen.getByLabelText("Period start"), "2000-01-01");
  await user.type(screen.getByLabelText("Period end"), "2020-12-31");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DataRequestForm", () => {
  it("asks a visitor to sign in and offers no form", async () => {
    stubFetch({ signedIn: false });
    render(<DataRequestForm />);
    const link = await screen.findByRole("link", {
      name: "Sign in to request data",
    });
    expect(link).toHaveAttribute(
      "href",
      "/auth/start?returnTo=/climate/data-request"
    );
    expect(screen.queryByLabelText("Purpose of the request")).toBeNull();
  });

  it("falls back to the sign-in step when the account check fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(<DataRequestForm />);
    expect(
      await screen.findByRole("link", { name: "Sign in to request data" })
    ).toBeInTheDocument();
  });

  it("says that a sign-in was not finished", async () => {
    window.history.replaceState(null, "", "?sign_in=expired");
    stubFetch({ signedIn: false });
    render(<DataRequestForm />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The sign-in was not finished"
    );
    window.history.replaceState(null, "", window.location.pathname);
  });

  it("signs out, and leaves nothing of the person for the next one", async () => {
    const user = userEvent.setup();
    const other = await stubSignOut(Response.json({ ok: true }));
    expect(screen.getByText("Signed in as Ada Researcher")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByRole("link", { name: "Sign in to request data" })
    ).toBeInTheDocument();
    const [path, options] = other.mock.calls[0] ?? [];
    expect(path).toBe("/auth/logout");
    expect(options.method).toBe("POST");
    expect(options.body.get("account")).toBe("ada");
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("opens auth's page when this site had no sign-in left to end", async () => {
    const user = userEvent.setup();
    const check = "https://auth.test/signed-out?app=weather";
    await stubSignOut(Response.json({ check, ok: true }));
    const assign = vi.fn();
    const { location } = window;
    vi.stubGlobal("location", { ...location, assign });
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(check));
    vi.stubGlobal("location", location);
  });

  it("keeps a draft unless the person confirms signing out", async () => {
    const user = userEvent.setup();
    const other = await stubSignOut(Response.json({ ok: true }));
    const purpose = screen.getByLabelText("Purpose of the request");
    const leave = () =>
      user.click(screen.getByRole("button", { name: "Sign out" }));
    await user.type(purpose, "My study");
    await leave();
    expect(other).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Keep writing" }));
    expect(purpose).toHaveValue("My study");
    await leave();
    expect(other).not.toHaveBeenCalled();
    await leave();
    expect(other).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Purpose of the request")).toBeNull();
  });

  it("signs out immediately after the person erases the draft", async () => {
    const user = userEvent.setup();
    const other = await stubSignOut(Response.json({ ok: true }));
    const field = screen.getByLabelText("Organisation");
    await user.type(field, "GMS");
    await user.clear(field);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(other).toHaveBeenCalledOnce();
  });

  it("says so when somebody else is signed in now", async () => {
    const user = userEvent.setup();
    await stubSignOut(new Response("", { status: 409 }));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nobody was signed out"
    );
  });

  it("says so when the sign-out did not work", async () => {
    const user = userEvent.setup();
    await stubSignOut(new Response("no", { status: 500 }));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You may still be signed in"
    );
    expect(screen.getByLabelText("Name")).toHaveValue("Ada Researcher");
  });

  it("fills name and email from the account and locks them", async () => {
    await renderSignedIn();
    expect(screen.getByLabelText("Name")).toHaveValue("Ada Researcher");
    expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Email")).toHaveValue("ada@example.test");
    expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
  });

  it("labels every control", async () => {
    await renderSignedIn();
    for (const label of [
      "Name",
      "Email",
      "Organisation",
      "Intended use",
      "Purpose of the request",
      "Stations or area",
      "Period start",
      "Period end",
      "Format",
    ]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
  });

  it("asks for consent before sending", async () => {
    const other = vi.fn();
    await renderSignedIn(other);
    const user = userEvent.setup();
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please agree to the conditions of use."
    );
    expect(other).not.toHaveBeenCalled();
  });

  it("posts a valid request without name or email and says it was received", async () => {
    const other = vi.fn().mockResolvedValue(new Response("{}"));
    await renderSignedIn(other);
    const user = userEvent.setup();
    await fillValidForm(user);
    await user.click(screen.getByLabelText(CONSENT_LABEL));
    await user.click(screen.getByRole("button", { name: "Send request" }));

    await waitFor(() => expect(other).toHaveBeenCalledOnce());
    const [url, init] = other.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/data-request");
    const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(sent.parameters).toEqual(["rainfall"]);
    expect(sent.consent).toBe(true);
    expect(sent.account).toBe("ada");
    expect(sent).not.toHaveProperty("name");
    expect(sent).not.toHaveProperty("email");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "We have received your request"
    );
  });

  it("keeps what was written when another account is signed in now", async () => {
    const other = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: "Nothing was sent." }, { status: 409 })
      );
    await renderSignedIn(other);
    const user = userEvent.setup();
    await fillValidForm(user);
    await user.click(screen.getByLabelText(CONSENT_LABEL));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing was sent."
    );
    expect(screen.getByLabelText("Purpose of the request")).toHaveValue(
      "Rainfall trends for a flood study."
    );
  });

  it("keeps what was written when the person is signed out meanwhile", async () => {
    const other = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ signInRequired: true }, { status: 401 })
      )
      .mockResolvedValueOnce(Response.json({ ok: true }, { status: 202 }));
    // A browser may draw before the message is on the page: focus must not depend on it.
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      draw(0);
      return 0;
    });
    await renderSignedIn(other);
    const user = userEvent.setup();
    await fillValidForm(user);
    await user.click(screen.getByLabelText(CONSENT_LABEL));
    const send = screen.getByRole("button", { name: "Send request" });
    await user.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing was sent, because you are signed out"
    );
    expect(
      screen.getByRole("link", { name: "Sign in (opens a new tab)" })
    ).toHaveAttribute("target", "_blank");
    expect(screen.getByLabelText("Purpose of the request")).toHaveValue(
      "Rainfall trends for a flood study."
    );

    await user.click(send);
    const thanks = await screen.findByRole("status");
    expect(thanks).toHaveTextContent("Thank you");
    // The form was longer than the screen: focus brings the message into view.
    await waitFor(() => expect(thanks).toHaveFocus());
  });

  it("shows the server's message when sending fails", async () => {
    const other = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: "Too many requests." }, { status: 429 })
      );
    await renderSignedIn(other);
    const user = userEvent.setup();
    await fillValidForm(user);
    await user.click(screen.getByLabelText(CONSENT_LABEL));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many requests."
    );
  });
});

describe("DataRequestForm before the page script runs", () => {
  it("shows the sign-in link, not the form, in the server markup", () => {
    const html = renderToString(<DataRequestForm />);
    expect(html).toContain('href="/auth/start?returnTo=/climate/data-request"');
    expect(html).not.toContain('type="submit"');
  });
});
