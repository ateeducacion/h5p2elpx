// content.xml in the form eXeLearning 4.0.6 saves it (#67), so opening and saving changes nothing.
// tests/upstream.test.ts checks the same against a real eXeLearning checkout.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { summarize } from "elpx-test-corpus";
import { convert } from "../src/convert/convert.ts";

const convertFixture = async (name: string) => {
  const data = new Uint8Array(readFileSync(join(import.meta.dir, "../../../fixtures/h5p", name)));
  return (await convert([{ kind: "h5p-bytes", data, filename: name }])).elpx;
};

describe("content.xml as eXeLearning saves it (#67)", () => {
  it("writes eXeLearning's defaults for metadata, pages and iDevices", async () => {
    const s = summarize(await convertFixture("flashcards.h5p"));
    expect(s.metadata).toMatchObject({
      exportSource: "true",
      pp_passScore: "5",
      pp_passScoreEveryActivity: "false",
      pp_globalFont: "default",
      pp_addExeLink: "true"
    });
    const page = s.pages[0]!;
    expect(page.props).toMatchObject({
      visibility: "true",
      highlight: "false",
      hidePageTitle: "false",
      editableInPage: "false",
      titleNode: ""
    });
    const idevice = page.blocks[0]!.idevices[0]!;
    expect(idevice.props).toEqual({ cssClass: "", teacherOnly: "false", visibility: "true" });
  });

  it("writes htmlView and jsonProperties without surrounding whitespace, and no text template on games", async () => {
    const idevices = summarize(await convertFixture("flashcards.h5p")).pages.flatMap((p) =>
      p.blocks.flatMap((b) => b.idevices)
    );
    const flipcards = idevices.find((d) => d.type === "flipcards")!;
    expect(flipcards.json).toBe("");
    for (const d of idevices) {
      expect(d.html).toBe(d.html.trim());
      expect(d.json).toBe(d.json.trim());
    }
  });

  it("refers to resources in the long form", async () => {
    const zip = await JSZip.loadAsync(await convertFixture("true-false-question.h5p"));
    const xml = await zip.file("content.xml")!.async("string");
    expect(xml).toContain("{{context_path}}/content/resources/file-582dbbc081261.jpg");
    expect(xml).not.toMatch(/\{\{context_path\}\}\/(?!content\/resources\/)/);
  });
});
