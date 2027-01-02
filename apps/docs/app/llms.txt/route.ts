import { apiPages, docsPages, markdownUrl, type Page } from "@/lib/markdown";
import { siteUrl } from "@/lib/base-path";

export const dynamic = "force-static";

const listOf = (pages: Page[]) =>
  pages
    .map(
      (page) =>
        `- [${page.data.title}](${markdownUrl(page)}): ${page.data.description}`,
    )
    .join("\n");

// The index of the documentation for agents, see https://llmstxt.org.
export const GET = () =>
  new Response(`# React Native WebGPU

> The WebGPU API for React Native, powered by Dawn, on iOS, tvOS, Android, macOS and the web.

## Documentation

${listOf(docsPages())}

## API reference

${listOf(apiPages())}

## Optional

- [All the documentation in one file](${siteUrl}/llms-full.txt)
- [Source code and issues](https://github.com/wcandillon/react-native-webgpu)
`);
