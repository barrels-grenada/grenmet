import { authGetStaffMe } from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { isAuthApiError } from "@barrelsgd/auth";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Shell } from "@/components/shell";
import { getAuthAppUrl } from "@/lib/auth-config";
import { RETURN_TO_HEADER } from "@/lib/request-guards";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
  serviceClient,
} from "@/lib/server-session";
import type { ServiceId } from "./navigation";
import { SERVICES } from "./navigation";
import { ServiceClient } from "./service-client";

type Admission =
  | { kind: "in"; user: SessionUserPublic }
  | { kind: "signed-out" }
  | { detail: string; kind: "refused"; twoStep: boolean };

/**
 * The staff gate of the services: the same question as in GMS Admin
 * (`GET /auth/staff/me`), so a service is open to the same people here. It needs no
 * organisation: what each person may see and do in a service, the API decides per call.
 */
async function admitStaff(): Promise<Admission> {
  const secret = await readSessionCookie();
  if (!secret) return { kind: "signed-out" };
  try {
    const { user } = await exchangeSessionForAccessToken(secret, false);
    const client = await serviceClient();
    await authGetStaffMe({ client }).unwrap();
    return user.is_active ? { kind: "in", user } : { kind: "signed-out" };
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) return { kind: "signed-out" };
    if (error.status !== 403) throw error;
    const { detail } = error;
    return {
      detail,
      kind: "refused",
      twoStep: twoStepProblemIn(detail) !== null,
    };
  }
}

/** Around every page of one service. */
export async function ServiceFrame({
  children,
  service,
}: {
  readonly children: ReactNode;
  readonly service: ServiceId;
}) {
  const admission = await admitStaff();
  if (admission.kind === "signed-out") {
    const returnTo = (await headers()).get(RETURN_TO_HEADER) ?? `/${service}`;
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  if (admission.kind === "refused") return <Refused {...admission} />;
  const { user } = admission;
  return (
    <Shell
      account={user.id}
      email={user.email}
      name={user.full_name || undefined}
      service={service}
      title={SERVICES.find(({ id }) => id === service)?.title ?? "Service"}
    >
      <ServiceClient user={user}>
        {/* Marks the page for the finger sizes in globals.css. */}
        <div className="contents" data-service={service}>
          {children}
        </div>
      </ServiceClient>
    </Shell>
  );
}

function Refused({
  detail,
  twoStep,
}: {
  readonly detail: string;
  readonly twoStep: boolean;
}) {
  return (
    <>
      <SkipLink />
      <main
        className="mx-auto max-w-xl space-y-3 p-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        <h1 className="text-2xl font-semibold">
          {twoStep ? "Two-step verification required" : "For airport staff"}
        </h1>
        <p className="text-muted-foreground">{detail}</p>
        {twoStep ? (
          <a
            className="flex min-h-12 items-center underline underline-offset-4"
            href={new URL("/security", getAuthAppUrl()).toString()}
          >
            Open account security
          </a>
        ) : null}
        <a
          className="flex min-h-12 items-center underline underline-offset-4"
          href="/signin"
        >
          Sign in again
        </a>
      </main>
    </>
  );
}
