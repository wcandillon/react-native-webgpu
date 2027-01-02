import { flattenTree } from "fumadocs-core/page-tree";

import { apiSource } from "@/lib/api-source";
import { siteUrl } from "@/lib/base-path";
import { source } from "@/lib/source";

export type Page =
  | ReturnType<typeof source.getPages>[number]
  | ReturnType<typeof apiSource.getPages>[number];

/** The pages of each part of the site, in the order of its sidebar. */
export const docsPages = (): Page[] =>
  flattenTree(source.pageTree.children).flatMap(
    (node) => source.getNodePage(node) ?? [],
  );
export const apiPages = (): Page[] =>
  flattenTree(apiSource.pageTree.children).flatMap(
    (node) => apiSource.getNodePage(node) ?? [],
  );

export const markdownUrl = (page: Page) => `${siteUrl}${page.url}/index.md`;

interface TypeEntry {
  name: string;
  description: string;
  simplifiedType: string;
  required: boolean;
}

/** The tables of types, compiled to JSON in an attribute, as Markdown lists. */
const listTypes = (markdown: string) =>
  markdown.replace(/<TypeTable\s+type="([^"]*)"\s*\/>/g, (_, json: string) => {
    const { entries } = JSON.parse(json.replaceAll("&#x22;", '"')) as {
      entries: TypeEntry[];
    };
    return entries
      .map(({ name, description, simplifiedType, required }) => {
        const text = description.replace(/\s+/g, " ").trim();
        return `- \`${name}${required ? "" : "?"}: ${simplifiedType}\`${text && `: ${text}`}`;
      })
      .join("\n");
  });

/** What a code sample shows: the lines above the cut only serve the type checker. */
const cleanSample = (fence: string) =>
  fence
    .replace(/^(\s*```\w+) twoslash\b/, "$1")
    .replace(/(^\s*```[^\n]*\n)[\s\S]*?\/\/ ---cut---[^\n]*\n/, "$1");

const cleanProse = (text: string, page: Page) =>
  text
    // The links work outside of the site, and stay in Markdown.
    .replace(
      /\]\((\/(?:docs|api)[^)#\s]*)?(#[^)\s]+)?\)/g,
      (link, path?: string, hash = "") =>
        path || hash
          ? `](${siteUrl}${(path ?? page.url).replace(/\/$/, "")}/index.md${hash})`
          : link,
    )
    // A button that copies a prompt is the prompt.
    .replace(/<CopyPrompt\s+prompt="([^"]*)"\s*\/>/g, "> $1")
    // A video is what its label says.
    .replace(
      /<LoopVideo[^>]*?\slabel="([^"]*)"[^>]*>\s*([\s\S]*?)\s*<\/LoopVideo>/g,
      (_, label: string, caption: string) =>
        `> Video: ${caption}\n>\n> ${label}.`,
    );

/** A page of the site as Markdown, for agents. */
export const markdown = async (page: Page) => {
  const { title, description } = page.data;
  const raw = await page.data.getText("raw");
  // The tables of types only exist once the page is compiled.
  const content = raw.includes("<auto-type-table")
    ? listTypes(await page.data.getText("processed"))
    : raw.replace(/^---\n[\s\S]*?\n---\n/, "");
  const body = content
    // The samples are at the odd indices.
    .split(/(^[ \t]*```[\s\S]*?^[ \t]*```[ \t]*$)/m)
    .map((part, i) => (i % 2 ? cleanSample(part) : cleanProse(part, page)))
    .join("");
  return `${[
    `# ${title}`,
    description,
    `[Read on the web](${siteUrl}${page.url})`,
    body.trim(),
  ]
    .filter(Boolean)
    .join("\n\n")}\n`;
};

export const markdownResponse = async (page: Page) =>
  new Response(await markdown(page), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
