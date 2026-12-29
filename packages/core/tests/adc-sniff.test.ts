import { describe, it, expect } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import { sniffAdcZip } from "../src/adc/sniff.ts";

const FIXTURES = resolve(__dirname, "../../../fixtures/adc");

describe("sniffAdcZip", () => {
  it("recognises native ADC bundles", async () => {
    const bytes = new Uint8Array(await readFile(resolve(FIXTURES, "sa1-native.zip")));
    const r = await sniffAdcZip(bytes);
    expect(r).not.toBeNull();
    expect(r!.flavor).toBe("native");
  });

  it("recognises ADC plain zip bundles", async () => {
    const bytes = new Uint8Array(await readFile(resolve(FIXTURES, "sa1-zip.zip")));
    const r = await sniffAdcZip(bytes);
    expect(r).not.toBeNull();
    expect(r!.flavor).toBe("zip");
    expect(r!.hasPlainJson).toBe(true);
  });

  it("recognises ADC SCORM 1.2 bundles", async () => {
    const bytes = new Uint8Array(await readFile(resolve(FIXTURES, "sa1-scorm12.zip")));
    const r = await sniffAdcZip(bytes);
    expect(r).not.toBeNull();
    expect(r!.flavor).toBe("scorm12");
  });

  it("returns null for an unrelated zip", async () => {
    const bytes = zipSync({ "hello.txt": strToU8("world") });
    expect(await sniffAdcZip(bytes)).toBeNull();
  });

  it("returns null for non-zip bytes", async () => {
    const bytes = new TextEncoder().encode("not a zip");
    expect(await sniffAdcZip(bytes)).toBeNull();
  });
});
