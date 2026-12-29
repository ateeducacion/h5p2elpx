import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { convert } from "../src/convert/convert.ts";
import { makeH5pZip } from "./_helpers.ts";

const TEMPLATE_PATH = resolve(__dirname, "../../../fixtures/elpx/template.elpx");
const hasTemplate = existsSync(TEMPLATE_PATH);

async function loadTemplate(): Promise<Uint8Array> {
  return new Uint8Array(await readFile(TEMPLATE_PATH));
}

async function convertText(opts: Record<string, unknown> = {}) {
  const templateBytes = await loadTemplate();
  const h5p = await makeH5pZip({
    mainLibrary: "H5P.Text",
    content: { text: "<p>hi</p>" }
  });
  return convert([{ kind: "h5p-bytes", data: h5p, filename: "t.h5p" }], {
    templateBytes,
    ...opts
  });
}

(hasTemplate ? describe : describe.skip)("conversion option flags", () => {
  it("enableSearch=false omits search_index.js and its <script> tag", async () => {
    const result = await convertText({ enableSearch: false });
    const zip = unzipSync(result.elpx);
    expect(zip["search_index.js"]).toBeUndefined();
    const html = strFromU8(zip["index.html"]!);
    expect(html).not.toContain("search_index.js");
  });

  it("enableSearch=true (default) ships search_index.js and references it", async () => {
    const result = await convertText({ enableSearch: true });
    const zip = unzipSync(result.elpx);
    expect(zip["search_index.js"]).toBeDefined();
    const html = strFromU8(zip["index.html"]!);
    expect(html).toContain("search_index.js");
  });

  it("enableMathJax=true injects the MathJax CDN script tag", async () => {
    const result = await convertText({ enableMathJax: true });
    const zip = unzipSync(result.elpx);
    const html = strFromU8(zip["index.html"]!);
    expect(html).toContain("mathjax@3");
    expect(html).toContain("tex-mml-chtml.js");
  });

  it("enableMathJax=false (default) does not include MathJax", async () => {
    const result = await convertText({});
    const zip = unzipSync(result.elpx);
    const html = strFromU8(zip["index.html"]!);
    expect(html).not.toContain("mathjax");
  });

  it("theme=nova swaps theme/* and writes the same name into content.xml", async () => {
    const result = await convertText({ theme: "nova" });
    const zip = unzipSync(result.elpx);
    expect(zip["theme/style.css"]).toBeDefined();
    const stagingRemnants: string[] = [];
    for (const path of Object.keys(zip)) {
      if (path.startsWith("themes/")) stagingRemnants.push(path);
    }
    expect(stagingRemnants).toEqual([]);
    const xml = strFromU8(zip["content.xml"]!);
    expect(xml).toMatch(/<key>theme<\/key>\s*<value>nova<\/value>/);
    expect(xml).toMatch(/<key>pp_theme<\/key>\s*<value>nova<\/value>/);
    const themeConfig = strFromU8(zip["theme/config.xml"]!);
    expect(themeConfig).toContain("<name>nova</name>");
  });

  it("theme=flux carries through to content.xml + theme/config.xml", async () => {
    const result = await convertText({ theme: "flux" });
    const zip = unzipSync(result.elpx);
    const xml = strFromU8(zip["content.xml"]!);
    expect(xml).toMatch(/<key>theme<\/key>\s*<value>flux<\/value>/);
    expect(xml).toMatch(/<key>pp_theme<\/key>\s*<value>flux<\/value>/);
    const themeConfig = strFromU8(zip["theme/config.xml"]!);
    expect(themeConfig).toContain("<name>flux</name>");
  });

  it("theme=base (default) also drops the themes/ staging dir", async () => {
    const result = await convertText({ theme: "base" });
    const zip = unzipSync(result.elpx);
    const stagingRemnants: string[] = [];
    for (const path of Object.keys(zip)) {
      if (path.startsWith("themes/")) stagingRemnants.push(path);
    }
    expect(stagingRemnants).toEqual([]);
  });
});
