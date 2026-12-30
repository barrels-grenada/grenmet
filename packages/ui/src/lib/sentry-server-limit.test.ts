import { describe, expect, it, vi } from "vitest";
import { createServerBeforeSend } from "./sentry-server-limit";

const HOUR = 60 * 60 * 1000;

function fault(lineno: number, value = "private words") {
  return {
    type: undefined,
    exception: {
      values: [
        {
          type: "Error",
          value,
          stacktrace: { frames: [{ filename: "page.js", lineno }] },
        },
      ],
    },
  };
}

describe("createServerBeforeSend", () => {
  it("removes private data from what it sends", () => {
    const sent = createServerBeforeSend()(fault(1));
    expect(sent?.exception.values[0]?.value).toBe("[redacted]");
  });

  it("sends one fault three times an hour, then again in the next hour", () => {
    let time = 0;
    const send = createServerBeforeSend(undefined, () => time);
    const sent = [1, 2, 3, 4].map(() => send(fault(1)) !== null);
    expect(sent).toEqual([true, true, true, false]);
    time = HOUR;
    expect(send(fault(1))).not.toBeNull();
  });

  it("still sends a different fault while one repeats", () => {
    const send = createServerBeforeSend(undefined, () => 0);
    for (let i = 0; i < 50; i += 1) send(fault(1));
    expect(send(fault(2))).not.toBeNull();
  });

  it("sends at most ten an hour in all", () => {
    const send = createServerBeforeSend(undefined, () => 0);
    const sent = Array.from({ length: 30 }, (_, line) => send(fault(line)));
    expect(sent.filter((event) => event !== null)).toHaveLength(10);
  });

  it("counts one place as one fault when only the message differs", () => {
    const send = createServerBeforeSend(undefined, () => 0);
    for (let i = 0; i < 20; i += 1) {
      const event = fault(1, `Unexpected token ${i}`);
      for (const value of event.exception.values) value.type = "SyntaxError";
      send(event);
    }
    expect(send(fault(2))).not.toBeNull();
  });

  it("tells two callers of the same Node.js function apart", () => {
    const send = createServerBeforeSend(undefined, () => 0);
    const fetchFault = (lineno: number) => ({
      type: undefined,
      exception: {
        values: [
          {
            type: "TypeError",
            value: "fetch failed",
            stacktrace: {
              frames: [
                { filename: "page.js", lineno, in_app: true },
                { filename: "node:undici", lineno: 1, in_app: false },
              ],
            },
          },
        ],
      },
    });
    for (let i = 0; i < 5; i += 1) send(fetchFault(1));
    expect(send(fetchFault(2))).not.toBeNull();
  });

  it("logs the place of a dropped fault once an hour, without its message", () => {
    const log = vi.fn();
    const send = createServerBeforeSend(log, () => 0);
    for (let i = 0; i < 9; i += 1) send(fault(7));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "Sentry limit reached, not sending: Error|page.js|7|\n"
    );
  });

  it("counts messages of several lines by type and never logs their text", () => {
    const log = vi.fn();
    const send = createServerBeforeSend(log, () => 0);
    const sent = Array.from({ length: 200 }, (_, i) => {
      const event = fault(1, `x\n at /J${i}:1:1`);
      for (const value of event.exception.values)
        value.stacktrace.frames.push({ filename: `/J${i}`, lineno: 1 });
      return send(event);
    });
    expect(sent.filter((event) => event !== null)).toHaveLength(3);
    expect(log.mock.calls).toEqual([
      ["Sentry limit reached, not sending: Error\n"],
    ]);
  });
});
