import type { Metadata } from "next";
import { SITE_NAME } from "@/lib/site";

const SHARE_IMAGE = {
  url: "/images/share.jpg",
  width: 1200,
  height: 630,
  alt: "Maurice Bishop International Airport from the air",
};

/** Title, description, canonical address and share preview of one page. */
export function pageMetadata({
  title,
  description,
  path,
}: {
  readonly title: string;
  readonly description: string;
  readonly path: string;
}): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title,
      description,
      url: path,
      siteName: SITE_NAME,
      type: "website",
      locale: "en_GB",
      images: [SHARE_IMAGE],
    },
  };
}
