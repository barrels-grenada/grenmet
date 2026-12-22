import { expect, it } from "vitest";
import {
  PROXY_BODY_LIMIT_BYTES,
  SERVER_ACTION_DEFAULT_BYTES,
} from "@/lib/proxy-body-limit";

it("covers a Server Action body and stays at 2 MB", () => {
  expect(PROXY_BODY_LIMIT_BYTES).toBeGreaterThanOrEqual(
    SERVER_ACTION_DEFAULT_BYTES
  );
  expect(PROXY_BODY_LIMIT_BYTES).toBeLessThanOrEqual(2 * 1024 * 1024);
});
