import { describe, expect, it } from "vitest";
import type { ErrorEvent, ErrorHint } from "./sentry-privacy";
import {
  scrubSentryEvent,
  scrubSentryTransaction,
  sentryTraceLifecycle,
} from "./sentry-privacy";

// A transaction as the SDK builds it: personal data in the URL, the query
// string, the transaction name (a token in the path) and span data.
const transactionWithPersonalData = {
  type: "transaction",
  transaction: "GET /bookings/manage/Xq9rT2vLp8sWz4nBcD1eF6gH",
  request: {
    url: "https://bookings.example.test/manage?email=jane.doe@example.test",
  },
  contexts: { trace: { op: "http.server", data: {} } },
  spans: [
    {
      description: "GET /bookings/manage/Xq9rT2vLp8sWz4nBcD1eF6gH",
      data: {
        "url.full":
          "https://bookings.example.test/manage/Xq9rT2vLp8sWz4nBcD1eF6gH?email=jane.doe@example.test",
      },
    },
  ],
};

describe("scrubSentryTransaction", () => {
  it("drops a transaction carrying an email in the query and a token in the path", () => {
    const hookInput = structuredClone(transactionWithPersonalData);
    expect(scrubSentryTransaction(hookInput)).toBeNull();
  });

  it("returns null for any input, so no performance data is sent", () => {
    expect(scrubSentryTransaction(undefined)).toBeNull();
    expect(scrubSentryTransaction({})).toBeNull();
    expect(scrubSentryTransaction(transactionWithPersonalData)).toBeNull();
  });
});

describe("sentryTraceLifecycle", () => {
  it("is static, so beforeSendTransaction runs for every transaction", () => {
    expect(sentryTraceLifecycle).toBe("static");
  });
});

describe("scrubSentryEvent tags", () => {
  it("keeps the phone-app error tags when their values are codes", () => {
    const event = scrubSentryEvent({
      tags: {
        app: "printix",
        error_class: "TypeError",
        release: "1.15.0",
        area: "offline-sync",
      },
    });
    expect(event.tags).toEqual({
      app: "printix",
      error_class: "TypeError",
      release: "1.15.0",
      area: "offline-sync",
    });
  });

  it("drops a phone-app tag whose value is not a code name", () => {
    const event = scrubSentryEvent({
      tags: {
        app: "Scanner for jane@example.test",
        error_class: "Error: token 12345",
        release: "x".repeat(40),
      },
    });
    expect(event.tags).toBeUndefined();
  });

  it("never keeps an inherited property name as a tag", () => {
    const event = scrubSentryEvent({
      tags: { constructor: "anything", area: "offline-sync" },
    });
    expect(event.tags).toEqual({ area: "offline-sync" });
  });
});

describe("scrubSentryEvent area and digest of a phone-app report", () => {
  it("keeps a schema-shaped area and digest on a phone-app report", () => {
    const event = scrubSentryEvent({
      tags: { app: "printix", area: "offline-sync", digest: "9f2c4a7b1e0d" },
    });
    expect(event.tags).toEqual({
      app: "printix",
      area: "offline-sync",
      digest: "9f2c4a7b1e0d",
    });
  });

  it("drops an area or digest that breaks the schema on a phone-app report", () => {
    const event = scrubSentryEvent({
      tags: { app: "printix", area: "Scan Value 4711", digest: "NOT-HEX" },
    });
    expect(event.tags).toEqual({ app: "printix" });
  });

  it("keeps a web event's own area and digest values", () => {
    const event = scrubSentryEvent({
      tags: { area: "Checkout_Flow", digest: "1234567890" },
    });
    expect(event.tags).toEqual({ area: "Checkout_Flow", digest: "1234567890" });
  });
});

describe("scrubSentryEvent text of a runtime error", () => {
  function sentText(type: string, value: string) {
    return scrubSentryEvent({ exception: { values: [{ type, value }] } })
      .exception?.values?.[0]?.value;
  }

  it("drops a broken JSON snippet that holds quotes of its own", () => {
    expect(
      sentText(
        "SyntaxError",
        `Unexpected token 'J', ..."",{"name":Jane Doe}]" is not valid JSON`
      )
    ).toBe(`Unexpected token 'J', ..."<text>"`);
  });

  it("drops a snippet that runs over several lines", () => {
    expect(
      sentText("SyntaxError", 'Unexpected token, "{\n"name": Jane\nDoe')
    ).toBe('Unexpected token, "<text>"');
  });

  it("keeps the code name an engine puts in single quotes", () => {
    const text = "Cannot read properties of undefined (reading 'name')";
    expect(sentText("TypeError", text)).toBe(text);
  });
});

describe("scrubSentryEvent and the API request ID", () => {
  const ID = "0123456789abcdef0123456789abcdef";
  const answer = (id: string) => ({
    originalException: Object.assign(new Error("failed"), {
      headers: new Headers({ "X-Request-ID": id }),
    }),
  });

  const tagsOf = (event: ErrorEvent, hint: ErrorHint) =>
    scrubSentryEvent(event, hint).tags;

  it("tags an error with the ID of the API answer that raised it", () => {
    expect(tagsOf({ tags: { area: "x" } }, answer(ID))).toEqual({
      area: "x",
      request_id: ID,
    });
    const uuid = "01234567-89ab-cdef-0123-456789abcdef";
    expect(tagsOf({}, answer(uuid))).toEqual({
      request_id: uuid,
    });
  });

  it("leaves out an ID a caller worded, and errors without an answer", () => {
    expect(tagsOf({}, answer("jane.doe-1990"))).toBeUndefined();
    expect(tagsOf({}, { originalException: "text" })).toBeUndefined();
    expect(tagsOf({}, {})).toBeUndefined();
  });
});
