// Converts every H5P fixture, saves the result again with a real eXeLearning checkout (its CLI imports,
// then exports) and requires the same content, metadata and navigation: what we write is what
// eXeLearning itself would write. Opt-in: EXELEARNING_DIR=/path/to/exelearning bun test (that checkout
// needs `bun install`).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compare, type Summary, summarize } from "elpx-test-corpus";
import { convert } from "../src/convert/convert.ts";

const EXE = process.env.EXELEARNING_DIR;
const FIXTURES = join(import.meta.dir, "../../../fixtures/h5p");

/** Keys eXeLearning 4.0.6 does not read back (exelearning/exelearning#2864); taken from what we wrote. */
const NOT_READ_BACK = ["pp_keywords", "pp_category", "pp_customStyles", "pp_exelearning_version"];
const withKnownIssues = (ours: Summary, resaved: Summary): Summary => ({
  ...resaved,
  metadata: {
    ...resaved.metadata,
    ...Object.fromEntries(
      NOT_READ_BACK.filter((k) => k in ours.metadata).map((k) => [k, ours.metadata[k]!])
    )
  }
});

describe.skipIf(!EXE)("eXeLearning saves what we write unchanged", () => {
  // Made and removed around the tests: bun runs a skipped describe's body too.
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "h5p2elpx-upstream-"));
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it.each(readdirSync(FIXTURES).filter((n) => n.endsWith(".h5p")))(
    "%s",
    async (name) => {
      const data = new Uint8Array(readFileSync(join(FIXTURES, name)));
      const { elpx } = await convert([{ kind: "h5p-bytes", data, filename: name }]);
      const input = join(dir, name.replace(/\.h5p$/, ".elpx"));
      const output = `${input}.resaved.elpx`;
      writeFileSync(input, elpx);
      const run = spawnSync(
        "bun",
        ["run", "src/cli/index.ts", "elp:export", input, output, "elpx"],
        {
          cwd: EXE,
          encoding: "utf8"
        }
      );
      expect(run.status, run.stderr).toBe(0);

      const ours = summarize(elpx);
      expect(compare(ours, withKnownIssues(ours, summarize(readFileSync(output))))).toEqual([]);
    },
    120_000
  );
});
