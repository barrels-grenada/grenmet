// One shared detection (packages/auth), so every app agrees on what a Worker is.
export { isCloudflareWorker } from "@barrelsgd/auth/server";
