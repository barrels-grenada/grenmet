import { hostCookieName } from "@barrelsgd/auth/server";
import { env } from "./env";

// `__Host-` cookies can be set only by this exact host (#3133).
export { hostCookieName } from "@barrelsgd/auth/server";

/** Options that delete a host cookie: they must match how it was set. */
export function hostCookieDeletion(name: string) {
  return {
    name: hostCookieName(name),
    path: "/",
    secure: env.NODE_ENV === "production",
  };
}
