// The shared corpus of .elpx packages (https://github.com/ateeducacion/elpx-test-corpus), used two ways:
// its expected results say what `validateElpx` must find, and its reader checks what we convert.
import { describe, it, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadIndex, readCorpusFile, resourcesOf, summarize } from "elpx-test-corpus";
import { validateElpx } from "../src/exe/validate.ts";
import { convert } from "../src/convert/convert.ts";

const { cases } = loadIndex();

/** What validateElpx says for each corpus diagnostic it knows. */
const MESSAGES: Record<string, string> = {
  ZIP_INVALID: "Not a valid ZIP",
  CONTENT_XML_MISSING: "Missing content.xml",
  XML_MALFORMED: "content.xml is not well-formed",
  MISSING_NAV_STRUCTURES: "Project has no pages",
  MISSING_PAGE_ID: "Page missing odePageId",
  DUPLICATE_ID: "Duplicate id",
  UNSAFE_PATH: "Unsafe entry path",
  MISSING_RESOURCE: "Referenced resource not found",
  MALFORMED_JSON_PROPERTIES: "jsonProperties is not valid JSON",
  ORPHAN_PAGE: "but no such page exists"
};

// Where we differ from eXeLearning on purpose or for now; each case is checked for what we do say.
const DIFFERENT_VERDICT: Record<string, string> = {
  // eXeLearning opens a project without pages; for a converter's output it is an error.
  "edge/empty-project": "Project has no pages",
  // eXeLearning strips a single top-level folder and opens a single nested package; validate does not.
  "edge/wrapped-in-folder": "Missing content.xml",
  "edge/nested-package": "Missing content.xml"
};

describe("validateElpx on the corpus", () => {
  const same = cases.filter((c) => !(c.id in DIFFERENT_VERDICT));

  it.each(same.map((c) => [c.id, c] as const))(
    "%s: the verdict and the findings are the expected ones",
    async (_, c) => {
      const r = await validateElpx(readCorpusFile(c.file));
      const messages = r.issues.map((i) => i.message);
      expect(r.ok).toBe(c.expected.valid);
      for (const code of [...c.expected.errors, ...c.expected.warnings]) {
        const expected = MESSAGES[code];
        if (expected) expect(messages.some((m) => m.includes(expected))).toBe(true);
      }
      // One warning per missing file, and none for a file that is there, whatever form the reference has.
      expect(messages.filter((m) => m.startsWith(MESSAGES.MISSING_RESOURCE!)).sort()).toEqual(
        c.expected.resources.missing.map((path) => `${MESSAGES.MISSING_RESOURCE}: ${path}`)
      );
      if (c.category === "valid") {
        expect(r.issues.filter((i) => i.level === "error")).toEqual([]);
        expect(messages.some((m) => m.includes(MESSAGES.MALFORMED_JSON_PROPERTIES!))).toBe(false);
      }
    }
  );

  it.each(Object.entries(DIFFERENT_VERDICT))("%s: refused, saying why", async (id, message) => {
    const r = await validateElpx(readCorpusFile(cases.find((c) => c.id === id)!.file));
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.level === "error" && i.message.includes(message))).toBe(true);
  });
});

describe("what we convert, read with the corpus", () => {
  const FIXTURES = join(import.meta.dir, "../../../fixtures/h5p");
  // Files copied into the project that nothing in it refers to: content that did not make it into the
  // activity (the dictation's audio), or dead weight. Tracked in #66; lower a number when one is fixed.
  const UNREFERENCED: Record<string, number> = {
    "dictation.h5p": 4,
    "interactive-book.h5p": 13,
    "course-presentation.h5p": 7,
    "iframe-embedder.h5p": 1,
    "questionnaire.h5p": 1,
    "LumiH5PIDMultiChoiceTest.h5p": 1
  };

  it.each(readdirSync(FIXTURES).filter((name) => name.endsWith(".h5p")))(
    "%s converts to a sound project",
    async (name) => {
      const data = new Uint8Array(readFileSync(join(FIXTURES, name)));
      const { elpx } = await convert([{ kind: "h5p-bytes", data, filename: name }]);

      // Strict XML, as eXeLearning reads it; pages, blocks and iDevices each with their own id.
      const summary = summarize(elpx);
      const blocks = summary.pages.flatMap((p) => p.blocks);
      const idevices = blocks.flatMap((b) => b.idevices);
      const ids = [...summary.pages, ...blocks, ...idevices].map((x) => x.id);
      expect(summary.pages.length).toBeGreaterThan(0);
      expect(idevices.length).toBeGreaterThan(0);
      expect(ids.every((id) => id !== "")).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      for (const d of idevices)
        if (d.json.trim() !== "") expect(() => JSON.parse(d.json)).not.toThrow();

      // Every reference points at a file of the package.
      const resources = resourcesOf(elpx);
      expect(resources.missing).toEqual([]);
      expect(resources.unused.length).toBe(UNREFERENCED[name] ?? 0);

      const validation = await validateElpx(elpx);
      expect(validation.issues.filter((i) => i.level === "error")).toEqual([]);
      expect(
        validation.issues.some((i) => i.message.startsWith("Referenced resource not found"))
      ).toBe(false);
    }
  );
});
