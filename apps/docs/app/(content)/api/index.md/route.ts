import { notFound } from "next/navigation";

import { apiSource } from "@/lib/api-source";
import { markdownResponse } from "@/lib/markdown";

export const dynamic = "force-static";

export async function GET() {
  const page = apiSource.getPage([]);
  if (!page) {
    notFound();
  }
  return markdownResponse(page);
}
