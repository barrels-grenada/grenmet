import "server-only";
import type { PublicPublishedProduct } from "@barrelsgd/api-client";
import { publishedProductsSchema } from "@barrelsgd/api-client";
import type { ProductKind } from "@barrelsgd/gms/products";
import { getAuthApiBaseUrl, getAuthApiPrefix } from "@/lib/auth-config";

/** Compatibility entrypoint for the dashboard; FastAPI owns product storage. */
export async function listPublishedProducts(
  kind?: ProductKind
): Promise<PublicPublishedProduct[]> {
  const url = new URL(
    `${getAuthApiPrefix()}/wxproducts/public/products`,
    getAuthApiBaseUrl()
  );
  if (kind) url.searchParams.set("kind", kind);
  const response = await fetch(url, {
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Weather products unavailable");
  const body = publishedProductsSchema.parse(await response.json());
  return body.products;
}
