import type { MetadataRoute } from "next";

import { siteUrl } from "@/lib/base-path";
import { apiPages, docsPages } from "@/lib/markdown";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${siteUrl}/` },
    ...[...docsPages(), ...apiPages()].map(({ url }) => ({
      url: `${siteUrl}${url}`,
    })),
  ];
}
