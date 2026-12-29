import { describe, expect, it } from "bun:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { addFile, listZip, readZip, writeZip, type Zip } from "../src/utils/zip.ts";

// Made with a script, as fflate does not write them: a ZIP64 archive of a.txt ("abc" 99 times) and b/c.txt,
// and one with a name in code page 437 plus the Info-ZIP Unicode Path field that carries it in UTF-8.
const ZIP64 =
  "UEsDBBQAAAAIAAAAIVxTZjeBCQAAACkBAAAFAAAAYS50eHRLTEpOHEVEIABQSwMEFAAAAAAAAAAhXIMW3IwBAAAAAQAA" +
  "AAcAAABiL2MudHh0eFBLAQIUABQAAAAIAAAAIVxTZjeB//////////8FABwAAAAAAAAAAAAAAP////9hLnR4dAEAGAAp" +
  "AQAAAAAAAAkAAAAAAAAAAAAAAAAAAABQSwECFAAUAAAAAAAAACFcgxbcjAEAAAABAAAABwAAAAAAAAAAAAAAAAAsAAAA" +
  "Yi9jLnR4dFBLBgYsAAAAAAAAAC0ALQAAAAAAAAAAAAIAAAAAAAAAAgAAAAAAAACEAAAAAAAAAFIAAAAAAAAAUEsGBwAA" +
  "AADWAAAAAAAAAAEAAABQSwUGAAAAAP///////////////wAA";
const UNICODE_PATH =
  "UEsDBBQAAAAIAAAAIVyDFtyMAwAAAAEAAAASAAAAbWFwYSBkZSBFc3BhpGEudHh0qwAAUEsBAhQAFAAAAAgAAAAhXIMW" +
  "3IwDAAAAAQAAABIAHAAAAAAAAAAAAAAAAAAAAG1hcGEgZGUgRXNwYaRhLnR4dHVwGAABHJOwI21hcGEgZGUgRXNwYcOx" +
  "YS50eHRQSwUGAAAAAAEAAQBcAAAAMwAAAAAA";
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Offset of the central directory of an archive with one entry and no comment. */
const directory = (zip: Uint8Array) => new DataView(zip.buffer).getUint32(zip.length - 6, true);

describe("readZip", () => {
  it("reads UTF-8 names that are not flagged as such, as many zippers write them", () => {
    const zip = zipSync({ "mapa de España.txt": strToU8("x") });
    zip[7] = 0;
    zip[directory(zip) + 9] = 0;
    expect([...readZip(zip).keys()]).toEqual(["mapa de España.txt"]);
    expect([...readZip(fromBase64(UNICODE_PATH)).keys()]).toEqual(["mapa de España.txt"]);
  });

  it("reads ZIP64 archives", () => {
    const zip = readZip(fromBase64(ZIP64));
    expect([...zip.keys()]).toEqual(["a.txt", "b/c.txt"]);
    expect(zip.get("a.txt")!.text()).toBe("abc".repeat(99));
  });

  it("resolves . and .., without climbing above the root", () => {
    const zip = zipSync({ "../../evil.txt": strToU8("x"), "a/./b/../c.txt": strToU8("x") });
    expect([...readZip(zip).keys()]).toEqual(["evil.txt", "a/c.txt"]);
  });

  it.each([1, 0xfffffff0])("refuses an entry whose declared size (%d) is false", (size) => {
    const zip = zipSync({ "a.txt": strToU8("0".repeat(5000)) });
    new DataView(zip.buffer).setUint32(directory(zip) + 24, size, true);
    expect(() => readZip(zip).get("a.txt")!.bytes()).toThrow("size mismatch");
  });

  it("refuses encrypted, truncated and foreign data", () => {
    const zip = zipSync({ "a.txt": strToU8("x") });
    expect(() => readZip(zip.slice(0, -10))).toThrow("Corrupted zip");
    expect(() => readZip(zip.slice(10))).toThrow("Corrupted zip");
    expect(() => readZip(strToU8("not a zip at all, but long enough"))).toThrow("Corrupted zip");
    zip[directory(zip) + 8] = 1;
    expect(() => readZip(zip)).toThrow("Encrypted zip");
  });
});

describe("writeZip", () => {
  it("keeps the order, and adds each folder once, before its first file", () => {
    const zip: Zip = new Map();
    addFile(zip, "index.html", "old");
    addFile(zip, "content/resources/a.txt", "a");
    addFile(zip, "content/resources/empty.txt", "");
    addFile(zip, "index.html", "new");
    const out = unzipSync(writeZip(zip));
    expect(Object.keys(out)).toEqual([
      "index.html",
      "content/",
      "content/resources/",
      "content/resources/a.txt",
      "content/resources/empty.txt"
    ]);
    expect(out["index.html"]).toEqual(strToU8("new"));
  });

  it("keeps the date and the DOS attributes of the entries that it read, and dates the new ones now", () => {
    const mtime = new Date(2020, 0, 2, 3, 4, 6);
    const zip = readZip(zipSync({ "old.txt": [strToU8("old"), { mtime, attrs: 0x01 }] }));
    addFile(zip, "new.txt", "new");
    const [old, added] = listZip(writeZip(zip));
    expect([old!.mtime, old!.attrs]).toEqual([mtime, 0x01]);
    expect(Math.abs(added!.mtime!.getTime() - Date.now())).toBeLessThan(5000);
  });

  it("writes an entry that had no date, with the time of writing", () => {
    const dateless = zipSync({ "a.txt": strToU8("a") });
    dateless.fill(0, directory(dateless) + 12, directory(dateless) + 16);
    const written = listZip(writeZip(readZip(dateless)));
    expect(written.map((entry) => entry.path)).toEqual(["a.txt"]);
    expect(Math.abs(written[0]!.mtime!.getTime() - Date.now())).toBeLessThan(5000);
  });

  it("keeps a file named __proto__ as a file", () => {
    const zip: Zip = new Map();
    addFile(zip, "__proto__", "x");
    addFile(zip, "a.txt", "a");
    expect([...readZip(writeZip(zip)).keys()]).toEqual(["__proto__", "a.txt"]);
  });
});
