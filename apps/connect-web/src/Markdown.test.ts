import { describe, expect, it } from "vite-plus/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./Markdown";

describe("remote conversation Markdown", () => {
  it("keeps active content and unsafe URL schemes inert while preserving file and web links", () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: "<script>globalThis.compromised=true</script>\n\n[unsafe](javascript:alert%281%29) [data](data:text/html,attack) [file](src/index.ts:12) [site](https://example.com/docs)",
        onOpenFile: () => undefined,
      }),
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).toContain('data-slot="inline-button"');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
