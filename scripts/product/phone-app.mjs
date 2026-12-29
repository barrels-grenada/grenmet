import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fill } from "./backend.mjs";

// The phone app's sign-in and its first screen, laid over the shell that
// `scripts/pwa/new-app.mjs` writes.
//
// The session rules are in the shared kit (docs/web/phone-sign-in-session.md). What an
// app adds to them, and its sign-in screens, are copied from Parking when the command
// runs, so a new app starts with today's repairs.
export const REFERENCE = "apps/pwa/carpark";

const COPIED = [
  "src/env.ts",
  "src/env.test.ts",
  "src/pages-files.test.ts",
  "public/_headers",
  "public/sw.js",
  "src/app/not-found.tsx",
  "src/app/page.tsx",
  "src/components/back-to-start.tsx",
  "src/components/back-to-start.test.tsx",
  "src/components/business-picker.tsx",
  "src/components/notice.tsx",
  "src/components/second-sign-in.test.tsx",
  "src/components/sign-in-screen.tsx",
  "src/components/product-app.tsx",
  "src/lib/problems.ts",
  "src/lib/problems.test.ts",
  "src/lib/report-error.ts",
  "src/lib/session.ts",
  "src/lib/session.test.ts",
  "src/test/product-fetch.ts",
];

/** Files of the plain shell that the signed-in app does not use. */
export const DROPPED = [
  "src/components/home.tsx",
  "src/components/home.test.tsx",
];

const LEFTOVER = /car ?park|\bpark(?:ing)?\b/iu;

/** One reference file in the new product's names. Throws if one was missed. */
export function renamed(source, plan, path = "file") {
  const text = [
    ["https://park.barrels.gd", plan.site],
    ["Ask the person who manages parking.", "Ask the business owner."],
    ["That car park or business", "That business"],
    ["Barrels Parking", plan.title],
    ['app="Parking"', `app="${plan.short}"`],
    ["carpark", plan.name],
  ].reduce((now, [from, to]) => now.replaceAll(from, () => to), source);
  // The product's own name may hold such a word ("Park Hire").
  const rest = text
    .replaceAll(plan.title, "")
    .replaceAll(`app="${plan.short}"`, "")
    .replaceAll(plan.site, "")
    .replaceAll(plan.name, "");
  const missed = LEFTOVER.exec(rest);
  if (missed) {
    throw new Error(
      `${REFERENCE}/${path} still says "${missed[0]}" after renaming; add it to renamed() in scripts/product/phone-app.mjs`
    );
  }
  return text;
}

const PRODUCT_API = `// The __TITLE__ calls. Every answer must match the generated schema before a
// screen shows it. The business is named in X-Barrels-Organisation.

import type {
  __CLASS__MyOrganisation,
  __CLASS__Overview,
} from "@barrelsgd/api-client";
import {
  __NAME__GetOverview,
  __NAME__GetOverviewResponseSchema,
  __NAME__ListMyOrganisations,
  __NAME__ListMyOrganisationsResponseSchema,
} from "@barrelsgd/api-client";
import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { AppSession } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's name in the sign-in routes (\`/auth/apps/{app}/...\`). */
export const APP_KEY = "__NAME__";

const REQUEST_TIMEOUT_MS = 15_000;

/** One business in the picker, as the API answers it. */
export type BusinessChoice = __CLASS__MyOrganisation;

function signal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

/** What the return from auth.barrels.gd gave back, checked by \`readCallback\`. */
export interface SignInReturn {
  readonly code: string;
  readonly state: string;
  readonly verifier: string;
}

/** The app's return address: its own page, which the registry lists exactly. */
export function returnAddress(): string {
  return \`\${window.location.origin}/\`;
}

/**
 * Swaps the one-use code and the PKCE verifier for the app's session (ADR-0086)
 * and stores it on \`session\`. Called only after the address was cleaned.
 */
export async function redeemSignIn(
  session: AppSession,
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<true>> {
  try {
    const login = await redeemCode({
      apiUrl: \`\${origin}/api/v1\`,
      code: result.code,
      config: { app: APP_KEY, authUrl, redirectUri: returnAddress() },
      fetcher: (url, init) =>
        fetch(new Request(url, { ...init, signal: signal() })),
      parse: parseLogin,
      state: result.state,
      verifier: result.verifier,
    });
    await session.takeOver(login);
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "__NAME__-sign-in", "verify");
  }
}

/** The businesses this person may use __TITLE__ for, by name. */
export async function listBusinesses(
  session: AppSession
): Promise<Outcome<BusinessChoice[]>> {
  try {
    const data = await session.call(async () => {
      const response = await __NAME__ListMyOrganisations({ signal: signal() });
      return response.data;
    });
    const parsed = __NAME__ListMyOrganisationsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "__NAME__-businesses");
  }
}

/** The first screen's answer for one business. */
export async function getOverview(
  session: AppSession,
  businessId: string
): Promise<Outcome<__CLASS__Overview>> {
  try {
    const data = await session.call(async () => {
      const response = await __NAME__GetOverview({
        headers: { "X-Barrels-Organisation": businessId },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = __NAME__GetOverviewResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "__NAME__-overview");
  }
}
`;

const WORKSPACE = `"use client";

import type { __CLASS__Overview } from "@barrelsgd/api-client";
import { useCallback, useEffect, useState } from "react";
import { Empty, Loading, ProblemNotice } from "@/components/notice";
import type { Problem } from "@/lib/problems";
import type { BusinessChoice } from "@/lib/product-api";
import { getOverview } from "@/lib/product-api";
import type { AppSession } from "@/lib/session";

/** One business's __TITLE__. The first screen: replace it with the app's own. */
export function Workspace({
  business,
  onSessionEnded,
  session,
}: {
  readonly business: BusinessChoice;
  readonly onSessionEnded: () => void;
  readonly session: AppSession;
}) {
  const [overview, setOverview] = useState<__CLASS__Overview | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    setOverview(null);
    const outcome = await getOverview(session, business.id);
    if (outcome.ok) {
      setOverview(outcome.value);
    } else if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
    } else {
      setProblem(outcome.problem);
    }
  }, [session, business.id, onSessionEnded]);

  useEffect(() => {
    void load();
  }, [load]);

  if (problem) {
    return <ProblemNotice onRetry={() => void load()} problem={problem} />;
  }
  if (overview === null) {
    return <Loading what="your records" />;
  }
  return (
    <section className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold tracking-tight break-words">
        {overview.organisation_name}
      </h1>
      <Empty>Nothing here yet. This app is being built.</Empty>
    </section>
  );
}
`;

const APP_TEST = `// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductApp } from "@/components/product-app";
import { BUSINESS_STORAGE_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import type { Routes } from "@/test/product-fetch";
import { json, loginBody, routeFetch } from "@/test/product-fetch";

vi.mock("@/env", () => ({
  env: {
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
    SITE_URL: "__SITE__",
  },
}));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const ORGS = "GET /api/v1/__NAME__/me/organisations";
const OVERVIEW = "GET /api/v1/__NAME__/org/overview";
const RE_BUSINESS = /Harbour Business/u;
const RE_ENDED = /session has ended/u;
const BUSINESS = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Business",
  role: "owner",
};

function routes(overrides: Routes = {}) {
  return routeFetch({
    [ORGS]: () => json(200, [BUSINESS]),
    [OVERVIEW]: () =>
      json(200, {
        organisation_id: BUSINESS.id,
        organisation_name: BUSINESS.name,
      }),
    [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    ...overrides,
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("__TITLE__", () => {
  it("sends the browser to the sign-in site with a challenge", async () => {
    routes();
    const navigate = vi.fn();
    render(<ProductApp navigate={navigate} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.searchParams.get("app")).toBe("__NAME__");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
  });

  it("opens the chosen business and names it in the request", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const asked: (string | null)[] = [];
    routes({
      [OVERVIEW]: (request) => {
        asked.push(request.headers.get("X-Barrels-Organisation"));
        return json(200, {
          organisation_id: BUSINESS.id,
          organisation_name: BUSINESS.name,
        });
      },
    });
    render(<ProductApp />);
    fireEvent.click(await screen.findByRole("button", { name: RE_BUSINESS }));
    expect(
      await screen.findByRole("heading", { level: 1, name: BUSINESS.name })
    ).toBeInTheDocument();
    expect(asked).toEqual([BUSINESS.id]);
  });

  it("offers another try when the first screen does not load", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, BUSINESS.id);
    let tries = 0;
    routes({
      [OVERVIEW]: () => {
        tries += 1;
        return tries === 1
          ? json(403, { detail: "no" })
          : json(200, {
              organisation_id: BUSINESS.id,
              organisation_name: BUSINESS.name,
            });
      },
    });
    render(<ProductApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: BUSINESS.name })
    ).toBeInTheDocument();
  });

  it("returns to sign-in when the server has ended the session", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routes({ [REFRESH]: () => json(401, { detail: "no" }) });
    render(<ProductApp />);
    expect(await screen.findByText(RE_ENDED)).toBeInTheDocument();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });
});
`;

const AGENTS = `# __TITLE__ (\`@barrelsgd/pwa-__NAME__\`)

Port **__PORT__** (local dev only). Static export (\`output: "export"\`, written
to \`out/\`), made by \`scripts/product/new-product.mjs\` on the shared phone-app
kit: read \`packages/pwa-kit/AGENTS.md\` before changing a shared part. Planned
public address: \`__SITE__\`. API: \`apps/api/fastapi/src/__NAME__/AGENTS.md\`.

## What exists

- Sign in at auth.barrels.gd (ADR-0086, PKCE, no secret), choose a business, first
  screen (\`src/components/workspace.tsx\`), sign out.
- The session rules, a second sign-in on a shared phone included, are in the kit
  (\`docs/web/phone-sign-in-session.md\`); \`src/lib/session.ts\` adds the app's name and
  API calls. \`src/lib/problems.ts\` and \`src/components/product-app.tsx\` are copies of
  the Parking files: a repair there is needed here too.
- \`public/sw.js\`, the kit's shared worker, opens the app without internet. Change it
  there (\`packages/pwa-kit/scripts/shell-worker.js\`).
- Placeholder icons in \`public/icons/\` (plain colour squares).

## Rules

- Everything stays static: no server actions, no route handlers, no API logic in the
  app. Backend logic goes in FastAPI (\`src/__NAME__/\`).
- Calls use \`@barrelsgd/api-client\` only; a response must pass the generated Zod
  schema or it is a failure, never data.
- Storage (ADR-0086): the session token and the chosen business id in
  \`localStorage\`; the access token in memory; the sign-in attempt in
  \`sessionStorage\` for the round trip only.
- \`src/env.ts\` is the only place that reads \`process.env\`. \`NEXT_PUBLIC_API_URL\`
  is the API origin; unset means "not connected".
- Errors: catch, show a fallback, call \`reportError\` (\`src/lib/report-error.ts\`).
- Colours: the \`--color-pwa-*\` names in \`src/styles/app.css\`, never \`--gm-*\`. When
  the look is decided, write \`docs/design/__NAME__.md\` and map it in
  \`scripts/docs/design-md.test.mjs\`.
- \`public/_headers\` allows the production API origin in \`connect-src\` and nothing
  else; the build rewrites it for staging. \`src/pages-files.test.ts\` checks it.
- Controls at least 44 px tall; inputs at 16 px or more so iPhone does not zoom.
- Tests: \`pnpm --filter @barrelsgd/pwa-__NAME__ test\`. Dev:
  \`pnpm dev:pwa:__NAME__\` (host only).

`;

const NEXT_DOCS = /\*\*Next\.js docs:\*\*[\s\S]*$/u;

/** The plain shell's layout, with the worker that opens the app without internet. */
function offlineLayout(source, plan) {
  return [
    [
      "import type { Metadata",
      'import { OfflineShell } from "@barrelsgd/pwa-kit/components/offline-shell";\nimport type { Metadata',
    ],
    [
      '<body className="font-sans">{children}</body>',
      `<body className="font-sans">
        <OfflineShell app="${plan.name}" enabled={env.OFFLINE_SHELL} />
        {children}
      </body>`,
    ],
  ].reduce((now, [from, to]) => {
    if (!now.includes(from)) {
      throw new Error(`The phone app shell's layout lost "${from}"`);
    }
    return now.replace(from, () => to);
  }, source);
}

/** The files to write over the plain shell, as [path in the app, contents]. */
export function signedInFiles(plan, shell) {
  const read = (path) => readFileSync(join(plan.root, REFERENCE, path), "utf8");
  const packageJson = JSON.parse(shell.get("package.json"));
  packageJson.dependencies = {
    "@barrelsgd/api-client": "workspace:*",
    ...packageJson.dependencies,
  };
  const nextDocs = NEXT_DOCS.exec(shell.get("AGENTS.md"))?.[0];
  if (!nextDocs) throw new Error("The phone app shell lost its Next.js note");
  return [
    ...COPIED.map((path) => [path, renamed(read(path), plan, path)]),
    ["package.json", `${JSON.stringify(packageJson, null, 2)}\n`],
    ["AGENTS.md", fill(AGENTS, plan) + nextDocs],
    [
      "src/app/layout.tsx",
      offlineLayout(shell.get("src/app/layout.tsx"), plan),
    ],
    ["src/lib/product-api.ts", fill(PRODUCT_API, plan)],
    ["src/components/workspace.tsx", fill(WORKSPACE, plan)],
    ["src/components/product-app.test.tsx", fill(APP_TEST, plan)],
  ];
}
