import { notFound } from "next/navigation";

import { apiSource } from "@/lib/api-source";
import { markdownResponse } from "@/lib/markdown";

export const dynamic = "force-static";

export const generateStaticParams = () =>
  apiSource
    .getPages()
    .filter(({ slugs }) => slugs.length === 1)
    .map(({ slugs: [page] }) => ({ page }));

export async function GET(
  _request: Request,
  context: RouteContext<"/api/[page]/index.md">,
) {
  const page = apiSource.getPage([(await context.params).page]);
  if (!page) {
    notFound();
  }
  return markdownResponse(page);
}
