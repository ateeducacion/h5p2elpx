import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convert } from "../src/convert/convert.ts";

describe("H5P.Dictation (#66)", () => {
  it("keeps the audio of every sentence next to its blank", async () => {
    const data = new Uint8Array(
      readFileSync(join(import.meta.dir, "../../../fixtures/h5p/dictation.h5p"))
    );
    const { project, report } = await convert([
      { kind: "h5p-bytes", data, filename: "dictation.h5p" }
    ]);
    const form = project.pages
      .flatMap((p) => p.blocks.flatMap((b) => b.iDevices))
      .find((d) => d.typeName === "form")!;
    const text = `${form.htmlView}\n${JSON.stringify(form.jsonProperties)}`;

    for (const file of [
      "sample-5a5127a9d63ac.mp3",
      "sampleAlternative-5a5127a422984.mp3",
      "sample-5a5127ba424de.mp3",
      "sampleAlternative-5a5127cbbb6e5.mp3"
    ]) {
      expect(text).toContain(`${file}`);
      expect(project.resources.some((r) => r.path.endsWith(`/${file}`))).toBe(true);
    }
    expect(text).toContain("<audio");
    // The blanks are still there, after their audio.
    expect(text).toMatch(/<audio[^>]*sample-5a5127a9d63ac\.mp3[\s\S]*The cake is a lie/);
    expect(report.summary.warnings).toBe(0);
  });
});
