import { apiPages, docsPages, markdown } from "@/lib/markdown";

export const dynamic = "force-static";

/** Every page of the documentation, in the order of the sidebar. */
export async function GET() {
  const articles = await Promise.all(
    [...docsPages(), ...apiPages()].map(markdown),
  );
  return new Response(articles.join("\n---\n\n"));
}
