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
  ZIP_ENCRYPTED: "Encrypted zip",
  RESOURCE_CORRUPTED: "CRC32 mismatch",
  DUPLICATE_ENTRY: "Repeated entry: content.xml",
  ENCODING_MISMATCH: "content.xml is not valid UTF-8",
  EXTERNAL_ENTITY: "External entities are not supported",
  MISSING_ROOT: "content.xml has no <ode> root element",
  MISSING_BLOCK_ID: "Block missing odeBlockId",
  MISSING_COMP_BLOCK_ID: "iDevice missing odeBlockId",
  MISSING_IDEVICE_ID: "iDevice missing odeIdeviceId",
  MISSING_IDEVICE_TYPE: "iDevice missing odeIdeviceTypeName",
  PAGE_CYCLE: "is in a cycle of pages",
  MISSING_NAV_STRUCTURES: "Project has no pages",
  MISSING_PAGE_ID: "Page missing odePageId",
  DUPLICATE_ID: "Duplicate id",
  UNSAFE_PATH: "Unsafe entry path",
  MISSING_RESOURCE: "Referenced resource not found",
  MALFORMED_JSON_PROPERTIES: "jsonProperties is not valid JSON",
  ORPHAN_PAGE: "but no such page exists",
  NO_PAGES: "Project has no pages"
};

/** Corpus codes validateElpx does not report on their own, and why. */
const IGNORED: Record<string, string> = {
  NESTED_PACKAGE_AMBIGUOUS: "nested packages are not opened, so it says Missing content.xml",
  MISSING_BLOCK_PAGE_ID: "a page without id is reported once; its blocks are not checked",
  MISSING_COMP_PAGE_ID: "a page without id is reported once; its iDevices are not checked",
  DUPLICATE_RESOURCE: "identical files are not compared",
  CASE_COLLISION: "names are not compared case-insensitively",
  BROKEN_INTERNAL_LINK: "links between pages are not followed",
  INSECURE_REMOTE: "remote addresses are not checked",
  LOCAL_FILE_REFERENCE: "only references to files of the package are checked",
  EMPTY_RESOURCE: "the content of the files is not checked",
  RESOURCE_TYPE_MISMATCH: "the content of the files is not checked",
  UNUSED_RESOURCE: "unreferenced files are checked on what we convert, below, not by validate"
};

// Where we differ from eXeLearning on purpose or for now; each case is checked for what we do say.
const DIFFERENT_VERDICT: Record<string, string> = {
  // eXeLearning opens a project without pages; for a converter's output it is an error.
  "edge/empty-project": "Project has no pages",
  // eXeLearning strips a single top-level folder and opens a single nested package; validate does not.
  "edge/wrapped-in-folder": "Missing content.xml",
  "edge/nested-package": "Missing content.xml",
  // eXeLearning imports a 2.x project; we only write and check the current format.
  "edge/legacy-elp": "Missing content.xml"
};

describe("validateElpx on the corpus", () => {
  const same = cases.filter((c) => !(c.id in DIFFERENT_VERDICT));

  it("knows every corpus code: it checks it or says why not", () => {
    const codes = new Set(cases.flatMap((c) => [...c.expected.errors, ...c.expected.warnings]));
    expect([...codes].filter((code) => !(code in MESSAGES) && !(code in IGNORED))).toEqual([]);
  });

  it("differs from the corpus only on cases that exist and that eXeLearning opens", () => {
    for (const id of Object.keys(DIFFERENT_VERDICT)) {
      expect([id, cases.find((c) => c.id === id)?.expected.valid]).toEqual([id, true]);
    }
  });

  it.each(same.map((c) => [c.id, c] as const))(
    "%s: the verdict and the findings are the expected ones",
    async (_, c) => {
      const r = await validateElpx(readCorpusFile(c.file));
      const messages = r.issues.map((i) => i.message);
      expect(r.ok).toBe(c.expected.valid);
      for (const code of [...c.expected.errors, ...c.expected.warnings]) {
        const expected = MESSAGES[code];
        if (expected)
          expect([code, messages.some((m) => m.includes(expected))]).toEqual([code, true]);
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
  // Source files the converted activity cannot show (#66): they are not copied, and the report says so.
  const DROPPED: Record<string, string[]> = {
    "LumiH5PIDMultiChoiceTest.h5p": ["config.json"],
    "course-presentation.h5p": [
      "imageGlobalBackground-56c5a318a5141.jpg",
      "imageSlideBackground-56c5a34a4470f.jpg",
      "imageSlideBackground-56c5a34e5743e.jpg",
      "imageSlideBackground-56c5a3514744b.jpg",
      "imageSlideBackground-56c5a35570519.jpg",
      "imageSlideBackground-56c5a358dfeeb.jpg",
      "imageSlideBackground-56c5a35d31b88.jpg"
    ],
    "iframe-embedder.h5p": ["file-58f4e1c3b6460.PNG"],
    "interactive-book.h5p": [
      "background-5eeccb8f6e42c.jpg",
      "coverImage-5eeca85d1c7b8.jpeg",
      "file-5e398a6d0b1f2.png",
      "file-5e398af83e5e7.jpg",
      "file-5e398b96072e0.jpeg",
      "file-5e398c1c9144d.jpeg",
      "file-5e398c5f4c235.jpeg",
      "file-5e398cf825397.jpeg",
      "file-5e3bd663826a9.png",
      "file-5e3c073907cda.png",
      "file-5e3c09ce0fe8d.png",
      "file-5e3c09eb87fb1.png",
      "file-5e3c0c0a1fcaf.png"
    ],
    "questionnaire.h5p": ["file-5a4d06a8cbabc.jpg"]
  };
  const fixtures = readdirSync(FIXTURES).filter((name) => name.endsWith(".h5p"));

  it("lists dropped files only for fixtures that exist", () => {
    expect(Object.keys(DROPPED).filter((name) => !fixtures.includes(name))).toEqual([]);
  });

  it.each(fixtures)("%s converts to a sound project", async (name) => {
    const data = new Uint8Array(readFileSync(join(FIXTURES, name)));
    const { elpx, report } = await convert([{ kind: "h5p-bytes", data, filename: name }]);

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
    // Nothing is left behind: a file is used, or it is not copied and the report names it (#66).
    expect(resources.unused).toEqual([]);
    const warnings = report.activities.flatMap((a) => a.warnings).join("\n");
    for (const file of DROPPED[name] ?? []) expect(warnings).toContain(file);
    expect(report.summary.warnings).toBe(report.activities.flatMap((a) => a.warnings).length);

    const validation = await validateElpx(elpx);
    expect(validation.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(
      validation.issues.some((i) => i.message.startsWith("Referenced resource not found"))
    ).toBe(false);
  });
});
