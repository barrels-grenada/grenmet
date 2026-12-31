import type { AnswerPublic, Criterion } from "@barrelsgd/api-client";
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
import { WriterProvider } from "@/components/writer";
import type { Standing } from "@/lib/inspections/answer";
import { WHO_DECIDES } from "@/lib/inspections/words";
import { unsaved } from "@/lib/unsaved";
import { AnswerSheet } from "./answer-sheet";
import { PointForm } from "./point-form";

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
const TO_DECIDE = /1 has a fault to decide about/u;
const NOTE = /^Note/u;
const SOMEBODY = /^Somebody else gave the answer/u;
const NOTE_OR_WHY = /^(?:Note|Why)/u;
const EGRETS = /Ten egrets/u;
const AT_ONCE = /^What you did at once/u;

/** An answer as FastAPI gives it: by default a friction of 0.6. */
const stands = (extra: Partial<Standing>): Standing => ({
  answered_by: "u-ben",
  choice: null,
  client_key: "k-ben",
  immediate_action: null,
  known_finding_id: null,
  location: null,
  note: null,
  number: 0.6,
  photo_ids: [],
  raise_now: false,
  result: "pass",
  severity: null,
  severity_reason: null,
  text: null,
  ...extra,
});

function reply(status: number, body: object) {
  post.mockImplementationOnce(() =>
    Promise.resolve(Response.json(body, { status }))
  );
}
const sent = (call: number) =>
  JSON.parse(post.mock.calls[call]?.[1].body as string);

const sheet = (
  now: number,
  answers: Record<string, Standing> = {},
  faults: Record<string, AnswerPublic[]> = {},
  withheld = false
) => (
  <AnswerSheet
    action="/api/org/gaa/inspections/ins_1/answer"
    answers={answers}
    faults={faults}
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
    withheld={withheld}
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
    expect(friction.getByLabelText("How serious")).not.toBeVisible();
  });

  it("keeps the details of a fault while its number is corrected", async () => {
    const { friction } = draw();
    const field = friction.getByRole("spinbutton", { name: "Friction" });
    fireEvent.change(field, { target: { value: "0.2" } });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    fireEvent.change(friction.getByLabelText("How serious"), {
      target: { value: "critical" },
    });
    fireEvent.change(friction.getByLabelText(AT_ONCE), {
      target: { value: "Closed the runway" },
    });
    // Between two numbers the field is empty or in range for a moment.
    for (const value of ["", "0.6", "0.3"]) {
      fireEvent.change(field, { target: { value } });
    }
    expect(friction.getByLabelText("How serious")).toBeVisible();
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save the fault" }));
    await screen.findByText(COUNT);
    expect(sent(0)).toMatchObject({
      immediate_action: "Closed the runway",
      severity: "critical",
      value: "0.3",
    });
  });

  it("sends no details of a fault with a number that is in order", async () => {
    const { friction } = draw();
    const field = friction.getByRole("spinbutton", { name: "Friction" });
    fireEvent.change(field, { target: { value: "0.2" } });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    fireEvent.change(field, { target: { value: "0.6" } });
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await screen.findByText(COUNT);
    expect(sent(0)).not.toHaveProperty("severity");
    expect(sent(0)).not.toHaveProperty("immediate_action");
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

  it("stops a link again on an iPhone after another answer was only pressed", () => {
    vi.stubGlobal("navigator", { maxTouchPoints: 5, userAgent: "iPhone" });
    const { lights } = draw();
    const link = document.createElement("a");
    link.href = "/gaa/work";
    document.body.append(link);
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    expect(fireEvent.click(link)).toBe(false);
    fireEvent.click(lights.getByRole("button", { name: "Not checked" }));
    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent.click(link)).toBe(true);
    link.remove();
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

describe("a note or photo after the answer is saved", () => {
  async function answered() {
    const { lights } = draw();
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await screen.findByText(COUNT);
    expect(lights.queryByRole("button", { name: "Save" })).toBeNull();
    return lights;
  }

  it("can save a note with the same answer", async () => {
    const lights = await answered();
    fireEvent.input(lights.getByLabelText(NOTE), {
      target: { value: "Two are dim" },
    });
    expect(unsaved.size).toBe(1);
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ answer: "pass", note: "Two are dim" });
    await waitFor(() => expect(unsaved.size).toBe(0));
  });

  it("can save a photo with the same answer, and take it off again", async () => {
    const lights = await answered();
    reply(201, { id: PHOTO });
    fireEvent.change(lights.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    await lights.findByRole("img", { name: "Edge lights, photo 1" });
    expect(unsaved.size).toBe(1);
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(sent(2)).toMatchObject({ answer: "pass", photo_ids: PHOTO });
    await waitFor(() => expect(unsaved.size).toBe(0));
    fireEvent.click(
      lights.getByRole("button", { name: "Take the last photo off" })
    );
    expect(unsaved.size).toBe(1);
    fireEvent.click(lights.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(unsaved.size).toBe(0));
    expect(lights.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("a reading for a point that was not checked", () => {
  async function unchecked() {
    const { friction } = draw();
    fireEvent.click(friction.getByRole("button", { name: "Not checked" }));
    fireEvent.change(friction.getByLabelText("Why"), {
      target: { value: "Too wet" },
    });
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await screen.findByText(COUNT);
    const read = () =>
      fireEvent.change(friction.getByRole("spinbutton"), {
        target: { value: "0.2" },
      });
    const write = () =>
      fireEvent.change(friction.getByLabelText(NOTE_OR_WHY), {
        target: { value: "Dry now" },
      });
    return { friction, read, write };
  }

  it.each(["reading first", "note first"])(
    "is saved with its fault, %s",
    async (order) => {
      const { friction, read, write } = await unchecked();
      const steps = order === "note first" ? [write, read] : [read, write];
      for (const step of steps) step();
      expect(friction.getByLabelText("How serious")).toBeVisible();
      // Enter in the number field presses the first submit button.
      const [first] = friction
        .getAllByRole<HTMLButtonElement>("button")
        .filter((button) => button.type === "submit");
      expect(first).toHaveAccessibleName("Save the fault");
      reply(201, { kind: "ok" });
      fireEvent.click(first as HTMLButtonElement);
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
      expect(sent(1)).toMatchObject({
        answer: "value",
        note: "Dry now",
        severity: "medium",
        value: "0.2",
      });
      await friction.findByText("Saved.");
    }
  );

  it("is not lost when it is typed while a photo is on its way", async () => {
    const { friction, read } = await unchecked();
    let arrive: (response: Response) => void = () => undefined;
    post.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        arrive = resolve;
      })
    );
    fireEvent.change(friction.getByLabelText("Add a photo"), {
      target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
    });
    read();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    arrive(Response.json({ id: PHOTO }, { status: 201 }));
    await friction.findByRole("img", { name: "Friction, photo 1" });
    expect(
      friction.getByRole("button", { name: "Save the fault" })
    ).toBeEnabled();
  });

  it("keeps 'Not checked' when only the note is changed", async () => {
    const { friction, write } = await unchecked();
    write();
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ answer: "not_checked", note: "Dry now" });
  });
});

type Act = "note" | "photo" | "reading" | "status";
const ACTS: Act[] = ["note", "photo", "reading", "status"];

/** Every order of every choice of these: 64 of four. */
function orders(acts: Act[]): Act[][] {
  return acts.flatMap((act) => [
    [act],
    ...orders(acts.filter((other) => other !== act)).map((rest) => [
      act,
      ...rest,
    ]),
  ]);
}

/** One number point, and what it must send next by what was done last. */
function drawPoint() {
  const { friction } = draw();
  const now = { answer: "", note: "", photos: [] as string[], value: "" };
  let photos = 0;
  const answers: Record<string, unknown>[] = [];
  post.mockImplementation((address: string, { body }: { body: string }) => {
    if (!address.startsWith("/api/photos/")) {
      answers.push(JSON.parse(body));
      return Promise.resolve(Response.json({ kind: "ok" }, { status: 201 }));
    }
    photos += 1;
    const id = PHOTO.slice(0, -1) + photos;
    now.photos.push(id);
    return Promise.resolve(Response.json({ id }, { status: 201 }));
  });
  const type = (field: HTMLElement, value: string) =>
    fireEvent.input(field, { target: { value } });
  const field = () => friction.getByRole<HTMLInputElement>("spinbutton");
  const act = {
    note(words = "A note") {
      type(friction.getByLabelText(NOTE_OR_WHY), words);
      now.note = words;
    },
    async photo() {
      fireEvent.change(friction.getByLabelText("Add a photo"), {
        target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] },
      });
      const name = `Friction, photo ${now.photos.length + 1}`;
      // The saved answer above the form shows its own photos.
      await waitFor(() =>
        expect(friction.getAllByRole("img", { name })).toHaveLength(1)
      );
    },
    reading(value = "0.2") {
      type(field(), value);
      now.answer = "value";
      now.value = value;
    },
    status() {
      fireEvent.click(friction.getByRole("button", { name: "Not checked" }));
      now.answer = "not_checked";
      if (!now.note) act.note("Too wet");
    },
  };
  /** As Enter does it: the first button that sends, again when it asks for more. */
  async function save(what: string) {
    const before = answers.length;
    for (let press = 0; press < 2 && answers.length === before; press += 1) {
      const [first] = friction
        .getAllByRole<HTMLButtonElement>("button")
        .filter((button) => button.type === "submit");
      fireEvent.click(first as HTMLButtonElement);
    }
    await waitFor(() => expect(answers, what).toHaveLength(before + 1));
    await waitFor(() => expect(unsaved.size, what).toBe(0));
    expect(answers.at(-1), what).toMatchObject({
      answer: now.answer,
      note: now.note,
      photo_ids: now.photos.join(","),
      ...(now.answer === "value" ? { value: now.value } : {}),
    });
    const left = now.answer === "value" ? now.value : "";
    expect(field().value, what).toBe(left);
  }
  return { act, save };
}

describe("a number point, in every order of its parts", () => {
  it.each([
    ["nothing saved", null],
    ["a reading saved", "reading"],
    ["'Not checked' saved", "status"],
    ["a reading saved, then 'Not checked'", "both"],
  ])(
    "saves what was done last: %s",
    async (_, start) => {
      for (const order of orders(ACTS)) {
        const answers = order.includes("reading") || order.includes("status");
        if (start === null && !answers) continue;
        const what = `${start}: ${order.join(", ")}`;
        const { act, save } = drawPoint();
        if (start === "reading" || start === "both") {
          act.reading("0.6");
          await save(`${what} (start)`);
        }
        if (start === "status" || start === "both") {
          act.status();
          await save(`${what} (start)`);
        }
        for (const step of order) await act[step]();
        await save(what);
        // Nothing of what was given up comes back with a later note or photo.
        act.note("Another note");
        await save(`${what} (note after)`);
        await act.photo();
        await save(`${what} (photo after)`);
        cleanup();
      }
    },
    60_000
  );
});

describe("the answer of somebody else", () => {
  it("does not send their text as one's own", () => {
    render(
      <PointForm
        action="/api/org/gaa/inspections/ins_1/answer"
        criterion={{ key: "birds", kind: "text", label: "Birds" }}
        known={[]}
        once=""
        onStands={vi.fn()}
        own={false}
        photos="/api/photos/gaa"
        place={null}
        saved={{
          choice: null,
          immediate_action: null,
          known_finding_id: null,
          location: null,
          note: null,
          number: null,
          photo_ids: [],
          raise_now: false,
          result: "pass",
          severity: null,
          severity_reason: null,
          text: "Ten egrets",
        }}
        skew={() => 0}
      />
    );
    expect(screen.getByRole("textbox", { name: "Birds" })).toHaveValue("");
    expect(screen.getByText(EGRETS)).toBeInTheDocument();
  });

  it("does not put their words under another name", () => {
    render(
      <PointForm
        action="/api/org/gaa/inspections/ins_1/answer"
        criterion={LIGHTS}
        known={[]}
        once=""
        onStands={vi.fn()}
        own={false}
        photos="/api/photos/gaa"
        place={null}
        saved={{
          choice: null,
          immediate_action: "Switched it off",
          known_finding_id: null,
          location: "Light 14",
          note: "Seen from the car",
          number: null,
          photo_ids: [PHOTO],
          raise_now: false,
          result: "fail",
          severity: "high",
          severity_reason: null,
          text: null,
        }}
        skew={() => 0}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Fault" }));
    expect(screen.getByLabelText(NOTE)).toHaveValue("");
    expect(screen.getByLabelText(AT_ONCE)).toHaveValue("");
    expect(screen.getByDisplayValue("Light 14")).toBeVisible();
    expect(screen.getByText(SOMEBODY)).toBeVisible();
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "Mine" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText(NOTE)).toHaveValue("");
  });
});

describe("a fault behind the answer that counts", () => {
  const fault = {
    ...stands({ client_key: "k-cy", note: "Two lights out", result: "fail" }),
    client_time: "2026-12-24T10:00:00Z",
    needs_decision: true,
    number: null,
  } as AnswerPublic;
  const inOrder = stands({ client_key: "k-ann", number: null });
  const lights = () =>
    within(screen.getAllByRole("listitem")[0] as HTMLElement);

  it("is decided by one press on either answer, and then gone", async () => {
    render(sheet(Date.now(), { lights: inOrder }, { lights: [fault] }));
    expect(screen.getByText(TO_DECIDE)).toBeVisible();
    expect(lights().getByText("Two lights out")).toBeVisible();
    reply(201, { kind: "ok" });
    fireEvent.click(lights().getByRole("button", { name: "In order" }));
    await lights().findByText("Saved.");
    expect(sent(0)).toMatchObject({ seen: "k-ann", seen_faults: '["k-cy"]' });
    expect(lights().queryByText("Two lights out")).toBeNull();
    expect(screen.queryByText(TO_DECIDE)).toBeNull();
  });

  const withheld = (answer: Standing, faults: AnswerPublic[], me = "u-ann") =>
    render(
      <WriterProvider id={me}>
        {sheet(Date.now(), { lights: answer }, { lights: faults }, true)}
      </WriterProvider>
    );

  it("stays open under the answer of who cannot read it", async () => {
    withheld(inOrder, [{ ...fault, note: null }]);
    expect(lights().getByText(WHO_DECIDES)).toBeVisible();
    reply(201, { kind: "ok" });
    fireEvent.click(lights().getByRole("button", { name: "In order" }));
    await lights().findByText("Saved.");
    expect(sent(0).seen_faults).toBe("[]");
    expect(lights().getByText(WHO_DECIDES)).toBeVisible();
  });

  it("is decided by who reported it, or not at all when it counts", () => {
    withheld(inOrder, [{ ...fault, answered_by: "u-ann" }]);
    expect(screen.queryByText(WHO_DECIDES)).toBeNull();
    cleanup();
    withheld(fault, []);
    expect(lights().getByText(WHO_DECIDES)).toBeVisible();
    expect(lights().queryByRole("button")).toBeNull();
  });

  it("keeps what was typed when a hidden fault came first", async () => {
    withheld(inOrder, []);
    fireEvent.input(lights().getByLabelText(NOTE), {
      target: { value: "By the gate" },
    });
    reply(409, { again: { answer: fault, faults: [] }, kind: "conflict" });
    fireEvent.click(lights().getByRole("button", { name: "Save" }));
    expect(await lights().findByText(WHO_DECIDES)).toBeVisible();
    expect(lights().getByLabelText(NOTE)).toHaveValue("By the gate");
    expect(lights().getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(lights().getByRole("button", { name: "Cancel" }));
    expect(lights().queryByRole("button")).toBeNull();
    expect(unsaved.size).toBe(0);
  });

  it("goes a hundred at a time", async () => {
    const many = Array.from({ length: 101 }, (_, at) => ({
      ...fault,
      client_key: `k-${at}`,
    }));
    render(sheet(Date.now(), { lights: inOrder }, { lights: many }));
    for (const count of [100, 1]) {
      reply(201, { kind: "ok" });
      fireEvent.click(lights().getByRole("button", { name: "In order" }));
      await waitFor(() =>
        expect(
          JSON.parse(sent(post.mock.calls.length - 1).seen_faults)
        ).toHaveLength(count)
      );
      await waitFor(() =>
        expect(lights().queryAllByText("Two lights out")).toHaveLength(
          count === 100 ? 1 : 0
        )
      );
    }
  });

  it("comes with an answer that the page did not show", async () => {
    render(sheet(Date.now(), { lights: inOrder }));
    const again = {
      answer: { ...inOrder, client_key: "k-b" },
      faults: [fault],
    };
    reply(409, { again, kind: "conflict", message: "Nothing was saved" });
    fireEvent.click(lights().getByRole("button", { name: "In order" }));
    expect(await lights().findByText("Two lights out")).toBeVisible();
    expect(sent(0).seen_faults).toBe("[]");
    reply(201, { kind: "ok" });
    fireEvent.click(lights().getByRole("button", { name: "Save" }));
    await lights().findByText("Saved.");
    expect(sent(1)).toMatchObject({ seen: "k-b", seen_faults: '["k-cy"]' });
  });
});

describe("an answer of somebody else that the page did not show", () => {
  const ANN = stands({ answered_by: "u-ann", client_key: "k-ann" });
  const BEN = stands({
    note: "Closed for works",
    number: null,
    result: "not_applicable",
  });
  const OVERTAKEN = {
    again: { answer: BEN },
    kind: "conflict",
    message: "Nothing was saved",
  };

  function open(answers: Record<string, Standing>) {
    render(
      <WriterProvider id="u-ann">{sheet(Date.now(), answers)}</WriterProvider>
    );
    const [lights, friction] = screen.getAllByRole("listitem");
    return {
      friction: within(friction as HTMLElement),
      lights: within(lights as HTMLElement),
    };
  }

  it("stays when only the note is changed on an old page, and both are shown", async () => {
    const { friction } = open({ friction: ANN });
    fireEvent.input(friction.getByLabelText(NOTE), {
      target: { value: "By the gate" },
    });
    reply(409, OVERTAKEN);
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    expect(await friction.findByRole("alert")).toHaveTextContent(
      "Nothing was saved"
    );
    expect(sent(0)).toMatchObject({ seen: "k-ann", value: "0.6" });
    // Ben's answer with its reason, and what Ann typed.
    expect(friction.getByText("Closed for works")).toBeVisible();
    expect(friction.getByText(SOMEBODY)).toBeVisible();
    expect(friction.getByLabelText(NOTE)).toHaveValue("By the gate");
    expect(friction.getByRole("spinbutton")).toHaveValue(0.6);
    expect(unsaved.size).toBe(1);
    // Only a second press puts hers in its place, as a new answer.
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await friction.findByText("Saved.");
    expect(sent(1)).toMatchObject({ note: "By the gate", seen: "k-ben" });
    expect(sent(1).request).not.toBe(sent(0).request);
    expect(friction.queryByText("Closed for works")).toBeNull();
    // The next one names hers.
    fireEvent.input(friction.getByLabelText(NOTE), {
      target: { value: "By the north gate" },
    });
    reply(201, { kind: "ok" });
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(sent(2).seen).toBe(sent(1).request);
  });

  it("can be left as it is: nothing of one's own stays behind", async () => {
    const { friction } = open({ friction: ANN });
    fireEvent.input(friction.getByLabelText(NOTE), {
      target: { value: "By the gate" },
    });
    reply(409, OVERTAKEN);
    fireEvent.click(friction.getByRole("button", { name: "Save" }));
    await friction.findByRole("alert");
    fireEvent.click(friction.getByRole("button", { name: "Cancel" }));
    expect(friction.getByText("Closed for works")).toBeVisible();
    expect(friction.queryByRole("alert")).toBeNull();
    expect(friction.getByLabelText(NOTE)).toHaveValue("");
    expect(friction.getByRole("spinbutton")).toHaveValue(null);
    await waitFor(() => expect(unsaved.size).toBe(0));
  });

  it("is shown when a point that looked empty was answered with one press", async () => {
    const { lights } = open({});
    const other = stands({
      location: "Light 14",
      number: null,
      result: "fail",
    });
    reply(409, { ...OVERTAKEN, again: { answer: other } });
    fireEvent.click(lights.getByRole("button", { name: "In order" }));
    await lights.findByRole("alert");
    expect(sent(0)).toMatchObject({ answer: "pass", seen: "" });
    expect(lights.getByRole("button", { name: "In order" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(unsaved.size).toBe(1);
    reply(201, { kind: "ok" });
    fireEvent.click(lights.getByRole("button", { name: "Save" }));
    await lights.findByText("Saved.");
    expect(sent(1)).toMatchObject({ answer: "pass", seen: "k-ben" });
  });

  it("changes nothing in the details of a fault that are open", async () => {
    const { lights } = open({});
    fireEvent.click(lights.getByRole("button", { name: "Fault" }));
    const other = stands({
      location: "Light 14",
      number: null,
      result: "fail",
      severity: "low",
    });
    reply(409, { ...OVERTAKEN, again: { answer: other } });
    fireEvent.click(lights.getByRole("button", { name: "Save the fault" }));
    await lights.findByRole("alert");
    expect(lights.getByDisplayValue("Runway 10/28")).toBeVisible();
    expect(lights.getByLabelText("How serious")).toHaveValue("high");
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
