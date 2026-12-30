import type { Criterion } from "@barrelsgd/api-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unsaved } from "@/lib/unsaved";
import { AnswerSheet } from "./answer-sheet";

const post = vi.fn();
const LIGHTS: Criterion = {
  key: "lights",
  kind: "pass_fail",
  label: "Edge lights",
  severity: "high",
};
const FRICTION: Criterion = {
  key: "friction",
  kind: "number",
  label: "Friction",
  min_value: 0.4,
};
const PHOTO = "00000000-0000-4000-8000-0000000000bb";
const HOUR = 3_600_000;
const COUNT = /1 of 2 points answered/u;
const NOTE = /^Note/u;

function reply(status: number, body: object) {
  post.mockImplementationOnce(() =>
    Promise.resolve(Response.json(body, { status }))
  );
}
const sent = (call: number) =>
  JSON.parse(post.mock.calls[call]?.[1].body as string);

const sheet = (now: number) => (
  <AnswerSheet
    action="/api/org/gaa/inspections/ins_1/answer"
    answers={{}}
    known={[
      {
        criterion_key: "lights",
        finding_id: "fnd_1",
        raised_at: "2026-12-20T10:00:00Z",
        title: "Light 14 out",
        work_order_number: "WO-7",
      },
    ]}
    now={now}
    once={{}}
    photos="/api/photos/gaa"
    place="Runway 10/28"
    sections={[
      { criteria: [LIGHTS, FRICTION], key: "runway", title: "Runway" },
    ]}
  />
);

function draw(now = Date.now()) {
  render(sheet(now));
  const [lights, friction] = screen.getAllByRole("listitem");
  return {
    friction: within(friction as HTMLElement),
    lights: within(lights as HTMLElement),
  };
}

beforeEach(() => {
  post.mockReset();
  vi.stubGlobal("fetch", post);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("answering a point", () => {
  it("chooses nothing beforehand, and saves 'In order' with one press", async () => {
    const { lights } = draw();
    const button = lights.getByRole("button", { name: "In order" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    reply(201, { kind: "ok" });
    fireEvent.click(button);
    await screen.findByText(COUNT);
    expect(sent(0)).toMatchObject({ answer: "pass", criterion: "lights" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(lights.getByRole("status")).toHaveTextContent("Saved.");
  });

  it("asks for a fault what the checklist and the place do not say", async () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    expect(post).not.toHaveBeenCalled();
    expect(lights.getByLabelText("How serious")).toHaveValue("high");
    expect(lights.getByDisplayValue("Runway 10/28")).toBeVisible();
    // Enter in a field must never save another answer.
    const submits = lights
      .getAllByRole<HTMLButtonElement>("button")
      .filter((button) => button.type === "submit");
    expect(submits.map((button) => button.value)).toEqual(["fail"]);
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "Save the fault" }));
    await screen.findByText(COUNT);
    expect(sent(0)).toMatchObject({
      answer: "fail",
      location: "Runway 10/28",
      severity: "high",
    });
  });

  it("sees a number out of range as a fault, and takes it back", () => {
    const { friction } = draw();
    const field = friction.getByRole("spinbutton", { name: "Friction" });
    fireEvent.change(field, { target: { value: "0.2" } });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    expect(post).not.toHaveBeenCalled();
    expect(friction.getByLabelText("How serious")).toBeVisible();
    fireEvent.change(field, { target: { value: "0.6" } });
    expect(friction.queryByLabelText("How serious")).toBeNull();
  });

  it("sends a photo at once and carries its id with the answer", async () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    reply(201, { id: PHOTO });
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    fireEvent.change(lights.getByLabelText("Add a photo"), {
      target: { files: [file] },
    });
    // An answer sent now would leave the photo behind.
    expect(
      lights.getByRole("button", { name: "Save the fault" })
    ).toBeDisabled();
    expect(lights.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await lights.findByRole("img", { name: "Edge lights, photo 1" });
    expect(post.mock.calls[0]?.[0]).toBe("/api/photos/gaa?product=inspections");
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "Save the fault" }));
    await screen.findByText(COUNT);
    expect(sent(1)).toMatchObject({ answer: "fail", photo_ids: PHOTO });
  });

  it("keeps the note and photos open after a photo is sent without a fault", async () => {
    const { lights } = draw();
    const part = lights.getByText("Note and photos").closest("details");
    fireEvent.click(lights.getByText("Note and photos"));
    await waitFor(() => expect(part).toHaveAttribute("open"));
    reply(201, { id: PHOTO });
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    fireEvent.change(lights.getByLabelText("Add a photo"), {
      target: { files: [file] },
    });
    await lights.findByRole("img", { name: "Edge lights, photo 1" });
    expect(part).toHaveAttribute("open");
    // Saved: then it folds.
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await screen.findByText(COUNT);
    await waitFor(() => expect(part).not.toHaveAttribute("open"));
  });

  it("says why a photo was refused, and keeps the rest", async () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    reply(429, { message: "Too many photos" });
    fireEvent.change(lights.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    expect(await lights.findByRole("alert")).toHaveTextContent(
      "Too many photos"
    );
    // Saved now, the fault would stand without its photo.
    const save = lights.getByRole("button", { name: "Save the fault" });
    expect(save).toBeDisabled();
    const link = document.createElement("a");
    link.href = "/gaa/inspections/ins_1/finish";
    document.body.append(link);
    expect(fireEvent.click(link)).toBe(false);
    expect(lights.getByRole("alert")).toHaveFocus();
    link.remove();
    // The camera keeps no copy, so the same photo can go again.
    reply(201, { id: PHOTO });
    fireEvent.click(
      lights.getByRole("button", { name: "Send this photo again" })
    );
    await lights.findByRole("img", { name: "Edge lights, photo 1" });
    expect(lights.queryByRole("alert")).toBeNull();
    expect(save).toBeEnabled();
    expect(post.mock.calls[1]?.[1].body).toBe(post.mock.calls[0]?.[1].body);
  });

  it("no longer warns before leaving once the answer is given up", () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    fireEvent.input(lights.getByRole("textbox", { name: NOTE }), {
      target: { value: "Broken" },
    });
    const asks = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(asks()).toBe(true);
    fireEvent.click(lights.getByRole("button", { name: "Cancel" }));
    expect(asks()).toBe(false);
  });

  it("knows that a fault is not saved when it was only pressed", async () => {
    const { lights } = draw();
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await screen.findByText(COUNT);
    expect(unsaved.size).toBe(0);
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    expect(unsaved.size).toBe(1);
    fireEvent.click(lights.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(unsaved.size).toBe(0));
  });

  it("gives up an unsent photo together with its answer", async () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    reply(502, { message: "No storage" });
    fireEvent.change(lights.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    await lights.findByRole("alert");
    fireEvent.click(lights.getByRole("button", { name: "Cancel" }));
    expect(lights.queryByText("Send this photo again")).toBeNull();
    expect(lights.getByRole("button", { name: "In order" })).toBeEnabled();
  });

  it("asks why a point was not checked", () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Not checked" }));
    expect(lights.getByLabelText("Why")).toBeRequired();
  });
});

describe("a browser without scripts", () => {
  it("has the level of a fault in the form, with nothing chosen", () => {
    const page = new DOMParser().parseFromString(
      renderToStaticMarkup(sheet(Date.now())),
      "text/html"
    );
    const level = page.querySelector<HTMLSelectElement>(
      "noscript select[name=severity]"
    );
    expect(level?.value).toBe("");
    expect(
      page.querySelector<HTMLInputElement>("noscript input[name=location]")
        ?.value
    ).toBe("Runway 10/28");
  });
});

describe("changing one's mind", () => {
  it("takes the note of a cancelled fault away with it", async () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    fireEvent.change(lights.getByLabelText(NOTE), {
      target: { value: "Broken" },
    });
    fireEvent.click(lights.getByRole("button", { name: "Cancel" }));
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await screen.findByText(COUNT);
    expect(sent(0)).toMatchObject({ answer: "pass", note: "" });
  });

  it("shows the old reason before another answer is saved with it", async () => {
    const { lights } = draw();
    fireEvent.click(lights.getByRole("button", { name: "Not checked" }));
    fireEvent.change(lights.getByLabelText("Why"), {
      target: { value: "Aircraft on it" },
    });
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "Save" }));
    await screen.findByText(COUNT);
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(lights.getByLabelText(NOTE)).toHaveValue("Aircraft on it");
  });

  it("shows the old note before another number is saved with it", async () => {
    const { friction } = draw();
    const field = friction.getByRole("spinbutton", { name: "Friction" });
    fireEvent.change(field, { target: { value: "0.6" } });
    fireEvent.change(friction.getByLabelText(NOTE), {
      target: { value: "Dry" },
    });
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await screen.findByText(COUNT);
    fireEvent.change(field, { target: { value: "0.7" } });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(friction.getByLabelText(NOTE)).toHaveValue("Dry");
    fireEvent.click(friction.getByRole("button", { name: "Cancel" }));
    // The same number in other writing is the same answer.
    fireEvent.change(field, { target: { value: "0.60" } });
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  });

  it("cannot change the form while it is on its way", async () => {
    const { lights } = draw();
    let answer: (response: Response) => void = () => undefined;
    post.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        answer = resolve;
      })
    );
    const button = lights.getByRole("button", { name: "In order" });
    fireEvent.click(button);
    const inert = () => button.closest("[inert]");
    await waitFor(() => expect(inert()).not.toBeNull());
    answer(Response.json({ kind: "ok" }));
    await screen.findByText(COUNT);
    expect(inert()).toBeNull();
  });
});

describe("an answer that got no reply", () => {
  it("keeps its key and time when it goes again, and gets new ones when changed", async () => {
    const { lights } = draw();
    const press = () =>
      fireEvent.click(lights.getByRole("button", { name: "In order" }));
    post.mockRejectedValueOnce(new Error("offline"));
    press();
    await lights.findByRole("alert");
    post.mockRejectedValueOnce(new Error("offline"));
    press();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    await lights.findByRole("alert");
    expect(sent(1)).toEqual(sent(0));
    fireEvent.change(lights.getByLabelText(NOTE), {
      target: { value: "All lit" },
    });
    reply(201, { kind: "ok" });
    press();
    await screen.findByText(COUNT);
    expect(sent(2).request).not.toBe(sent(0).request);
  });

  it("carries the server's time when the device's clock is wrong", async () => {
    const { lights } = draw(Date.now() + HOUR);
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await screen.findByText(COUNT);
    const ahead = Date.parse(sent(0).at) - Date.now();
    expect(Math.abs(ahead - HOUR)).toBeLessThan(HOUR / 60);
  });

  it.each([
    ["this page", window.location.pathname, HOUR],
    ["another page", "/gaa/log", 0],
  ])("measures the clock from the arrival of %s", async (_, path, behind) => {
    // The document came an hour ago; only its own page counts from there.
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      {
        name: new URL(path, window.location.href).href,
        responseStart: Date.now() - HOUR - performance.timeOrigin,
      },
    ] as never);
    const { lights } = draw();
    vi.mocked(performance.getEntriesByType).mockRestore();
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await screen.findByText(COUNT);
    const ahead = Date.parse(sent(0).at) - Date.now();
    expect(Math.abs(ahead - behind)).toBeLessThan(HOUR / 60);
  });
});
