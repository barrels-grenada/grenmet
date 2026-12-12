import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conditionsFor,
  parseNetworkProfile,
  SLOW_NETWORK,
  scrollsSideways,
} from "./network-profile.ts";

const NAMES_THE_VARIABLE = /NETWORK_PROFILE/u;

test("the slow profile matches the #2872 baseline", () => {
  assert.equal(SLOW_NETWORK.latency, 400);
  assert.equal(SLOW_NETWORK.downloadThroughput, 50_000);
  assert.equal(SLOW_NETWORK.uploadThroughput, 50_000);
  assert.equal(SLOW_NETWORK.offline, false);
});

test("NETWORK_PROFILE unset or empty means no throttling", () => {
  assert.equal(parseNetworkProfile(undefined), "none");
  assert.equal(parseNetworkProfile(""), "none");
  assert.equal(parseNetworkProfile("none"), "none");
  assert.equal(conditionsFor("none"), undefined);
});

test("NETWORK_PROFILE=slow selects the slow profile, any case", () => {
  assert.equal(parseNetworkProfile("slow"), "slow");
  assert.equal(parseNetworkProfile(" SLOW "), "slow");
  assert.equal(conditionsFor("slow"), SLOW_NETWORK);
});

test("an unknown NETWORK_PROFILE throws instead of running unthrottled", () => {
  assert.throws(() => parseNetworkProfile("fast"), NAMES_THE_VARIABLE);
});

test("sideways scroll tolerates one pixel of rounding", () => {
  assert.equal(scrollsSideways({ scrollWidth: 390, clientWidth: 390 }), false);
  assert.equal(scrollsSideways({ scrollWidth: 391, clientWidth: 390 }), false);
  assert.equal(scrollsSideways({ scrollWidth: 420, clientWidth: 390 }), true);
});
