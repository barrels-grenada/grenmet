import type { IncidentDetail } from "@barrelsgd/api-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flash = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: flash }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "tok", userId: "user-a" }),
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", userId: "user-a" }),
}));

import { POST as action } from "@/app/api/org/[org]/incidents/[id]/action/route";
import { POST as check } from "@/app/api/org/[org]/incidents/[id]/check/route";
import { POST as close } from "@/app/api/org/[org]/incidents/[id]/close/route";
import { POST as note } from "@/app/api/org/[org]/incidents/[id]/note/route";
import { POST as reopen } from "@/app/api/org/[org]/incidents/[id]/reopen/route";
import { dropAllWords } from "@/lib/kept-words";
import { signInAfterPost } from "@/lib/request-guards";
import IncidentPage from "./page";

const at = "2026-12-22T12:00:00Z";
const actor = "00000000-0000-4000-8000-000000000001";
const item = {
  id: "chk_1",
  label: "Example first check",
  required: true,
  position: 1,
  done_at: null,
  done_by: null,
};
const incident: IncidentDetail = {
  id: "inc_1",
  reference: "INC-1",
  status: "open",
  title: "Debris",
  summary: null,
  category_id: null,
  location: null,
  exercise: false,
  reported_by: actor,
  reported_by_name: null,
  occurred_at: at,
  opened_at: at,
  closed_at: null,
  closed_by: null,
  created_at: at,
  updated_at: at,
  checks: [item],
  timeline: [],
  notes: [],
};
const params = Promise.resolve({ org: "gaa", id: incident.id });
const write = vi.fn<(request: Request) => Promise<Response>>();
const read = vi.fn<() => Response>();
/** What the safety module answers; without the right by default. */
const safety = vi.fn<(url: string) => Response>();

beforeEach(() => {
  vi.resetAllMocks();
  read.mockImplementation(() => Response.json(incident));
  safety.mockImplementation(() =>
    Response.json({ detail: "No right" }, { status: 403 })
  );
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.method !== "GET") return write(request);
    if (request.url.includes("/cases/org/")) return safety(request.url);
    if (request.url.includes("/requests/org/"))
      return Response.json({ detail: "No right" }, { status: 403 });
    if (!request.url.endsWith("/organisations/mine")) return read();
    return Response.json([
      {
        membership_id: "m1",
        status: "active",
        role: "member",
        joined_at: at,
        organisation: {
          id: "org-1",
          slug: "gaa",
          name: "Airport",
          kind: "client",
          status: "active",
        },
      },
    ]);
  });
});

afterEach(() => {
  cleanup();
  dropAllWords();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function show() {
  cleanup();
  render(await IncidentPage({ params }));
}

/** Submit the rendered fields without a click handler, then follow the flash. */
async function post(name: string, route: typeof check, code: string) {
  const { form } = screen.getByRole<HTMLButtonElement>("button", { name });
  if (!form) throw new Error("Missing form");
  expect(form.method).toBe("post");
  const url = new URL(form.action);
  const [, path] = code.split(".");
  expect(url.pathname).toBe(`/api/org/gaa/incidents/inc_1/${path}`);
  const body = new URLSearchParams();
  for (const [key, value] of new FormData(form)) body.set(key, String(value));
  const request = new Request(url.href, {
    method: "POST",
    headers: { host: url.host, origin: url.origin },
    body,
  });
  const response = await route(request, { params });
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    `${url.origin}/gaa/incidents/inc_1`
  );
  const cookie = response.cookies.get("ops_flash");
  expect(cookie).toMatchObject({ value: code, path: "/gaa/incidents/inc_1" });
  flash.mockReturnValue(cookie);
  dropAllWords();
  await show();
}

describe("the incident page", () => {
  it("keeps the page links and form controls sized for phone and tablet", async () => {
    await show();
    for (const name of ["All incidents", "Write an action"]) {
      expect(screen.getByRole("link", { name })).toHaveClass("max-lg:min-h-11");
    }
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveClass("min-h-11");
    }
    for (const field of screen.getAllByRole("textbox")) {
      expect(field).toHaveClass("text-base", "md:text-base", "lg:text-sm");
    }
  });

  it.each(["open", "closed"] as const)(
    "says in every form who opened it (%s)",
    async (status) => {
      read.mockReturnValueOnce(Response.json({ ...incident, status }));
      await show();
      const forms = [...document.querySelectorAll('form[method="post"]')];
      expect(forms).toHaveLength(status === "open" ? 4 : 1);
      for (const form of forms) {
        expect(form.querySelector('[name="writer"]')).toHaveValue("user-a");
      }
    }
  );

  it("offers a safety issue only to a person with the right", async () => {
    const name = "Raise a safety issue from this incident";
    let keys = ["safety.cases.read"];
    await show();
    expect(screen.queryByRole("link", { name })).toBeNull();
    safety.mockImplementation((url) =>
      Response.json(
        url.endsWith("/me")
          ? { permission_keys: keys }
          : { count: 0, data: [], page: 1, size: 100, total_pages: 1 }
      )
    );
    await show();
    expect(screen.queryByRole("link", { name })).toBeNull();
    cleanup();
    keys = ["safety.cases.read", "safety.cases.write"];
    await show();
    expect(screen.getByRole("link", { name })).toHaveAttribute(
      "href",
      "/gaa/safety/new?incident=inc_1"
    );
  });

  it("allows one native check post while it is pending", async () => {
    const second = { ...item, id: "chk_2", label: "Example second check" };
    read.mockReturnValueOnce(
      Response.json({ ...incident, checks: [item, second] })
    );
    await show();
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Mark done Example first check",
    });
    const form = button.form;
    if (!form) throw new Error("Missing form");
    expect(fireEvent.submit(form)).toBe(true);
    for (const submit of screen.getAllByRole("button"))
      expect(submit).toBeDisabled();
    expect(new FormData(form).get("check_id")).toBe(item.id);
    expect(fireEvent.submit(form)).toBe(false);
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    expect(button).toBeEnabled();
  });

  it("allows one enhanced send while the note is pending", async () => {
    await show();
    let finish: (response: Response) => void = () => undefined;
    const send = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    vi.stubGlobal("fetch", send);
    fireEvent.input(screen.getByLabelText("Note"), {
      target: { value: "Example note" },
    });
    const noteForm = screen.getByRole<HTMLButtonElement>("button", {
      name: "Add note",
    }).form;
    const checkForm = screen.getByRole<HTMLButtonElement>("button", {
      name: "Mark done Example first check",
    }).form;
    if (!(noteForm && checkForm)) throw new Error("Missing form");
    expect(fireEvent.submit(noteForm)).toBe(false);
    expect(fireEvent.submit(noteForm)).toBe(false);
    expect(fireEvent.submit(checkForm)).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(String(send.mock.calls[0]?.[1].body))).toMatchObject({
      text: "Example note",
    });
    await act(async () =>
      finish(
        Response.json(
          { kind: "conflict", message: "Example refusal" },
          { status: 409 }
        )
      )
    );
    expect(await screen.findByText("Example refusal")).toBeVisible();
    expect(fireEvent.submit(checkForm)).toBe(true);
  });

  it("releases the buttons when a post is stopped and the page stays", async () => {
    await show();
    vi.useFakeTimers();
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Mark done Example first check",
    });
    if (!button.form) throw new Error("Missing form");
    fireEvent.submit(button.form);
    expect(button).toBeDisabled();
    act(() => {
      vi.runAllTimers();
    });
    expect(button).toBeEnabled();
  });

  it("does not show another page's lost post here", async () => {
    // A cookie set for "/gaa" is also sent to every page under it.
    const lost = signInAfterPost(
      new Request("https://ops.barrels.gd/api/org/gaa/incident", {
        method: "POST",
      })
    );
    flash.mockImplementation((name: string) => lost.cookies.get(name));
    await show();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("disables reopening while the reason is being posted", async () => {
    read.mockReturnValueOnce(Response.json({ ...incident, status: "closed" }));
    await show();
    const button = screen.getByRole<HTMLButtonElement>("button");
    if (!button.form) throw new Error("Missing form");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined))
    );
    fireEvent.change(screen.getByLabelText("Reason for reopening"), {
      target: { value: "Example reason" },
    });
    fireEvent.submit(button.form);
    expect(button).toBeDisabled();
  });

  it("says a later success, not an older lost post", async () => {
    const cookies: Record<string, string> = {
      ops_flash: "ok.note",
      "ops_lost.gaa.incidents.inc_1": "signed-out.post",
    };
    flash.mockImplementation((name: string) => ({ value: cookies[name] }));
    await show();
    expect(screen.getByRole("status")).toHaveTextContent("Note added.");
  });

  it.each([
    "failed.action",
    "conflict.action",
    "failed.note",
    "conflict.note",
    "failed.reopen",
    "conflict.reopen",
  ])("says that the typed text is not kept after %s", async (code) => {
    flash.mockReturnValue({ value: code });
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The text you typed was not kept."
    );
  });

  it.each(["failed.check", "conflict.close"])(
    "says nothing about typed text after %s",
    async (code) => {
      flash.mockReturnValue({ value: code });
      await show();
      expect(screen.getByRole("alert")).not.toHaveTextContent("typed");
    }
  );

  it("ticks a checklist item and shows it done", async () => {
    await show();
    expect(screen.getByText("To do (required)")).toBeVisible();
    const done = { ...item, done_at: "2026-12-23T01:15:00Z", done_by: actor };
    write.mockResolvedValueOnce(Response.json(done));
    read.mockReturnValueOnce(Response.json({ ...incident, checks: [done] }));
    await post("Mark done Example first check", check, "ok.check");
    const request = write.mock.calls[0]?.[0];
    expect(request?.method).toBe("PATCH");
    expect(request?.url).toContain("/incidents/inc_1/checks/chk_1");
    expect(request?.headers.get("x-barrels-organisation")).toBe("org-1");
    expect(request?.headers.get("authorization")).toBe("Bearer tok");
    expect(await request?.json()).toEqual({ done: true });
    expect(screen.getByText("Done")).toBeVisible();
    const checklist = screen.getByRole("region", { name: "Checklist" });
    expect(checklist).toHaveTextContent("22/12/2026");
    expect(checklist).toHaveTextContent("21:15");
    expect(screen.getByRole("status")).toHaveTextContent("Checklist updated.");
    write.mockResolvedValueOnce(Response.json(item));
    await post("Undo Example first check", check, "ok.check");
    expect(await write.mock.calls[1]?.[0].json()).toEqual({ done: false });
  });

  it("explains a refused action if the incident just closed", async () => {
    await show();
    fireEvent.change(screen.getByLabelText("What was done"), {
      target: { value: "Cleared apron" },
    });
    write.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    read.mockReturnValueOnce(Response.json({ ...incident, status: "closed" }));
    await post("Record action", action, "conflict.action");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This incident is locked. The action was not recorded."
    );
  });

  it("close stays refused while a required item is open", async () => {
    await show();
    write.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    await post("Close incident", close, "conflict.close");
    expect(screen.getByRole("alert")).toHaveTextContent("required checklist");
    expect(screen.getByText("To do (required)")).toBeVisible();
  });

  it.each([
    { button: "Add note", field: "Note", route: note, code: "failed.note" },
    {
      button: "Record action",
      field: "What was done",
      route: action,
      code: "failed.action",
    },
  ])("asks for a check before retrying $button", async (form) => {
    await show();
    fireEvent.change(screen.getByLabelText(form.field), {
      target: { value: "Apron checked" },
    });
    write.mockRejectedValueOnce(new TypeError("Connection lost"));
    await post(form.button, form.route, form.code);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Check the list below before you try again."
    );
  });

  it("asks for a check when a checklist update is unconfirmed", async () => {
    await show();
    write.mockRejectedValueOnce(new TypeError("Connection lost"));
    await post("Mark done Example first check", check, "failed.check");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not confirm the change. Check the list below."
    );
  });

  it("asks for a check when reopening is unconfirmed", async () => {
    read.mockReturnValueOnce(Response.json({ ...incident, status: "closed" }));
    await show();
    fireEvent.change(screen.getByLabelText("Reason for reopening"), {
      target: { value: "More debris" },
    });
    write.mockRejectedValueOnce(new TypeError("Connection lost"));
    await post("Reopen incident", reopen, "failed.reopen");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not confirm whether the incident was reopened. Check the timeline below."
    );
  });

  it("a refused private note shows the refusal notice", async () => {
    await show();
    const privacy = screen.getByRole("checkbox");
    expect(privacy).toHaveAccessibleDescription(
      "If your role lacks access to private notes, the note is refused and the text is not kept."
    );
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: "Restricted findings" },
    });
    fireEvent.click(privacy);
    write.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await post("Add note", note, "forbidden.note");
    expect(write).toHaveBeenCalledTimes(1);
    expect(await write.mock.calls[0]?.[0].json()).toEqual({
      text: "Restricted findings",
      private: true,
    });
    expect(screen.getByRole("alert")).toHaveTextContent("does not allow");
    expect(screen.queryByText("Restricted findings")).toBeNull();
  });

  it("keeps a private note separate from the timeline", async () => {
    const entry = {
      id: "note_1",
      text: "Review pending",
      private: true,
      author_id: actor,
      author_name: null,
      created_at: at,
    };
    await show();
    expect(screen.getByText("No notes to show.")).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("Note"), {
      target: { value: entry.text },
    });
    write.mockResolvedValueOnce(Response.json(entry, { status: 201 }));
    read.mockReturnValueOnce(Response.json({ ...incident, notes: [entry] }));
    await post("Add note", note, "ok.note");
    const notes = screen.getByRole("region", { name: "Notes" });
    expect(notes).toHaveTextContent("Private");
    expect(notes).toHaveTextContent(entry.text);
    const timeline = screen.getByRole("region", { name: "Timeline" });
    expect(timeline).not.toHaveTextContent(entry.text);
  });

  it("reopen needs a reason", async () => {
    read.mockImplementation(() =>
      Response.json({ ...incident, status: "closed" })
    );
    await show();
    const reason = screen.getByLabelText("Reason for reopening");
    expect(reason).toBeRequired();
    fireEvent.change(reason, { target: { value: "   " } });
    await post("Reopen incident", reopen, "invalid.reopen");
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("reason");
    fireEvent.change(screen.getByLabelText("Reason for reopening"), {
      target: { value: " More debris " },
    });
    write.mockResolvedValueOnce(Response.json(incident));
    read.mockReturnValueOnce(Response.json(incident));
    await post("Reopen incident", reopen, "ok.reopen");
    expect(await write.mock.calls[0]?.[0].json()).toEqual({
      reason: "More debris",
    });
    expect(screen.getByRole("status")).toHaveTextContent("Incident reopened.");
  });

  it("a closed incident offers reopen only", async () => {
    read.mockReturnValueOnce(Response.json({ ...incident, status: "closed" }));
    await show();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button")).toHaveAccessibleName("Reopen incident");
    expect(screen.getByText("To do (required)")).toBeVisible();
  });

  it("shows an empty draft without write controls", async () => {
    read.mockReturnValueOnce(
      Response.json({ ...incident, status: "draft", checks: [] })
    );
    await show();
    expect(screen.getByText("No checklist items.")).toBeVisible();
    expect(
      screen.getByText("This incident is a draft and is read only here.")
    ).toBeVisible();
    expect(screen.getByText("Nothing recorded yet.")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a failed read without offering writes", async () => {
    read.mockReturnValueOnce(Response.json({}, { status: 503 }));
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
