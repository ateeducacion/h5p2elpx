import { describe, it, expect } from "bun:test";
import JSZip from "jszip";
import { validateElpx } from "../src/exe/validate.ts";
import { convert } from "../src/convert/convert.ts";
import { makeH5pZip } from "./_helpers.ts";

describe("validateElpx", () => {
  it("flags a non-ZIP as invalid", async () => {
    const r = await validateElpx(new Uint8Array([1, 2, 3]));
    expect(r.ok).toBe(false);
  });

  it("flags a ZIP without content.xml as invalid", async () => {
    const z = new JSZip();
    z.file("readme.txt", "hi");
    const bytes = new Uint8Array(await z.generateAsync({ type: "uint8array" }));
    const r = await validateElpx(bytes);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Missing content.xml"))).toBe(true);
  });

  describe("resource references (#64)", () => {
    const R = "{{context_path}}";
    /** A one-page project whose only iDevice has this htmlView and jsonProperties, plus these files. */
    const project = async (html: string, json: string, files: string[]): Promise<string[]> => {
      const z = new JSZip();
      z.file(
        "content.xml",
        `<?xml version="1.0" encoding="UTF-8"?><ode xmlns="http://www.intef.es/xsd/ode" version="2.0"><odeNavStructures><odeNavStructure><odePageId>p1</odePageId><odeParentPageId></odeParentPageId><pageName>P</pageName><odeNavStructureOrder>0</odeNavStructureOrder><odePagStructures><odePagStructure><odePageId>p1</odePageId><odeBlockId>b1</odeBlockId><blockName>B</blockName><odePagStructureOrder>0</odePagStructureOrder><odeComponents><odeComponent><odePageId>p1</odePageId><odeBlockId>b1</odeBlockId><odeIdeviceId>i1</odeIdeviceId><odeIdeviceTypeName>text</odeIdeviceTypeName><htmlView><![CDATA[${html}]]></htmlView><jsonProperties><![CDATA[${json}]]></jsonProperties><odeComponentsOrder>0</odeComponentsOrder></odeComponent></odeComponents></odePagStructure></odePagStructures></odeNavStructure></odeNavStructures></ode>`
      );
      for (const name of files) z.file(name, "x");
      const r = await validateElpx(new Uint8Array(await z.generateAsync({ type: "uint8array" })));
      return r.issues
        .map((i) => i.message)
        .filter((m) => m.startsWith("Referenced resource not found"));
    };

    it("resolves the long form eXeLearning writes, in htmlView and in jsonProperties", async () => {
      const html = `<p><img src="${R}/content/resources/img/photo.png" alt="" /></p>`;
      const json = JSON.stringify({ textTextarea: html });
      expect(await project(html, json, ["content/resources/img/photo.png"])).toEqual([]);
    });

    it("resolves the short form and percent-encoded names", async () => {
      const html = `<p><img src="${R}/pic.png" alt="" /><img src="${R}/mapa%20de%20Espa%C3%B1a.png" alt="" /></p>`;
      expect(
        await project(html, "", [
          "content/resources/pic.png",
          "content/resources/mapa de España.png"
        ])
      ).toEqual([]);
    });

    it("reports a missing file once, whether htmlView or jsonProperties refers to it", async () => {
      expect(await project(`<img src="${R}/content/resources/ghost.png">`, "", [])).toEqual([
        "Referenced resource not found: content/resources/ghost.png"
      ]);
      const inJson = JSON.stringify({
        a: `<img src="${R}/ghost.png">`,
        b: `${R}/content/resources/ghost.png`
      });
      expect(await project("", inJson, [])).toEqual([
        "Referenced resource not found: content/resources/ghost.png"
      ]);
    });

    it("maps every short-form reference to content/resources/, as the HTML export does", async () => {
      // html-export turns {{context_path}}/libs/tool.js into content/resources/libs/tool.js.
      expect(
        await project(`<script src="${R}/libs/tool.js"></script>`, "", ["libs/tool.js"])
      ).toEqual(["Referenced resource not found: content/resources/libs/tool.js"]);
    });

    it("reads names with spaces, parentheses and apostrophes, as the ADC converter writes them", async () => {
      const html = `<img src="${R}/mapa de España.png"><img src="${R}/photo%20(1).png"><a href='${R}/l&#39;eau.pdf'>x</a>`;
      expect(
        await project(html, "", [
          "content/resources/mapa de España.png",
          "content/resources/photo (1).png",
          "content/resources/l'eau.pdf"
        ])
      ).toEqual([]);
    });

    it("decodes HTML entities in htmlView, also inside CSS url()", async () => {
      const html = `<div style="background-image: url(&quot;${R}/content/resources/bg.png&quot;)"></div><img src="${R}/a&amp;b.png">`;
      expect(
        await project(html, "", ["content/resources/bg.png", "content/resources/a&b.png"])
      ).toEqual([]);
    });

    it("ignores a query string or a fragment", async () => {
      const html = `<a href="${R}/content/resources/guide.pdf#page=3">g</a><video src="${R}/clip.mp4?t=10"></video>`;
      expect(
        await project(html, "", ["content/resources/guide.pdf", "content/resources/clip.mp4"])
      ).toEqual([]);
    });

    it("accepts a file whose real name contains a percent sequence", async () => {
      expect(
        await project("", JSON.stringify({ u: `${R}/descuento%20verano.png` }), [
          "content/resources/descuento%20verano.png"
        ])
      ).toEqual([]);
    });

    it("reads jsonProperties as JSON, so escaped slashes and \\u escapes resolve", async () => {
      const json = String.raw`{"a":"{{context_path}}\/content\/resources\/x.png","b":"<img src=\"{{context_path}}/Espa\u00f1a.png\">"}`;
      expect(
        await project("", json, ["content/resources/x.png", "content/resources/España.png"])
      ).toEqual([]);
      expect(await project("", json, [])).toEqual([
        "Referenced resource not found: content/resources/x.png",
        "Referenced resource not found: content/resources/España.png"
      ]);
    });

    it("percent-decodes relative content/resources/ references too", async () => {
      expect(
        await project(`<img src="content/resources/mapa%20de%20Espa%C3%B1a.png">`, "", [
          "content/resources/mapa de España.png"
        ])
      ).toEqual([]);
    });

    it("keeps a path that is not percent-encoding as written", async () => {
      expect(
        await project(`<img src="${R}/100%.png">`, "", ["content/resources/100%.png"])
      ).toEqual([]);
    });
  });

  describe("packages that are not sound (#65)", () => {
    /** content.xml with one odeNavStructure per given page; each page has one block and one iDevice. */
    const contentXml = (
      pages: { id: string; block: string; idevice: string; json?: string }[]
    ): string =>
      `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE ode SYSTEM "content.dtd">\n<ode xmlns="http://www.intef.es/xsd/ode" version="2.0"><odeNavStructures>${pages
        .map(
          (p, n) =>
            `<odeNavStructure><odePageId>${p.id}</odePageId><odeParentPageId></odeParentPageId><pageName>P</pageName><odeNavStructureOrder>${n}</odeNavStructureOrder><odePagStructures><odePagStructure><odePageId>${p.id}</odePageId><odeBlockId>${p.block}</odeBlockId><blockName>B</blockName><odePagStructureOrder>0</odePagStructureOrder><odeComponents><odeComponent><odePageId>${p.id}</odePageId><odeBlockId>${p.block}</odeBlockId><odeIdeviceId>${p.idevice}</odeIdeviceId><odeIdeviceTypeName>text</odeIdeviceTypeName><htmlView><![CDATA[<p>x</p>]]></htmlView><jsonProperties><![CDATA[${p.json ?? "{}"}]]></jsonProperties><odeComponentsOrder>0</odeComponentsOrder></odeComponent></odeComponents></odePagStructure></odePagStructures></odeNavStructure>`
        )
        .join("")}</odeNavStructures></ode>`;
    const validate = async (xml: string, extra: Record<string, string> = {}) => {
      const z = new JSZip();
      z.file("content.xml", xml);
      for (const [name, body] of Object.entries(extra)) z.file(name, body);
      return validateElpx(new Uint8Array(await z.generateAsync({ type: "uint8array" })));
    };
    const messages = (
      r: { issues: { level: string; message: string }[] },
      level: string
    ): string[] => r.issues.filter((i) => i.level === level).map((i) => i.message);
    const sound = [{ id: "p1", block: "b1", idevice: "i1" }];

    it("accepts a sound project", async () => {
      const r = await validate(contentXml(sound));
      expect([r.ok, messages(r, "error")]).toEqual([true, []]);
      expect(r.issues.some((i) => i.message.includes("jsonProperties"))).toBe(false);
    });

    it("refuses a content.xml that is not well-formed", async () => {
      const r = await validate(contentXml(sound).replace("</pageName>", ""));
      expect(r.ok).toBe(false);
      expect(messages(r, "error")[0]).toStartWith("content.xml is not well-formed:");
    });

    it("reports ids used twice, across pages, blocks and iDevices", async () => {
      const r = await validate(
        contentXml([
          { id: "p1", block: "b1", idevice: "i1" },
          { id: "p1", block: "b2", idevice: "i1" },
          { id: "p3", block: "b3", idevice: "b3" }
        ])
      );
      expect(r.ok).toBe(false);
      expect(messages(r, "error")).toEqual([
        "Duplicate id: page p1 is already the id of a page",
        "Duplicate id: iDevice i1 is already the id of an iDevice",
        "Duplicate id: iDevice b3 is already the id of a block"
      ]);
    });

    it("reports an entry that climbs out of the extraction folder", async () => {
      const r = await validate(contentXml(sound), { "../../evil.txt": "x" });
      expect(r.ok).toBe(false);
      expect(messages(r, "error")).toEqual(["Unsafe entry path: ../../evil.txt"]);
    });

    it.each([
      ["absolute", "/etc/passwd"],
      ["backslash", "..\\evil.txt"],
      ["drive letter", "C:/evil.txt"],
      ["mid-path", "content/../../evil.txt"]
    ])("reports an unsafe %s entry name", async (_, name) => {
      expect(messages(await validate(contentXml(sound), { [name]: "x" }), "error")).toEqual([
        `Unsafe entry path: ${name}`
      ]);
    });

    it("reports an unsafe entry even when a later entry has the same resolved name", async () => {
      const r = await validate(contentXml(sound), { "../../evil.txt": "x", "evil.txt": "y" });
      expect(messages(r, "error")).toEqual(["Unsafe entry path: ../../evil.txt"]);
    });

    it("reports an unsafe directory entry", async () => {
      const z = new JSZip();
      z.file("content.xml", contentXml(sound));
      z.folder("../../outside");
      const r = await validateElpx(new Uint8Array(await z.generateAsync({ type: "uint8array" })));
      expect(messages(r, "error")).toEqual(["Unsafe entry path: ../../outside/"]);
    });

    it("reports an unsafe entry in a package without content.xml", async () => {
      const z = new JSZip();
      z.file("../../evil.txt", "x");
      const r = await validateElpx(new Uint8Array(await z.generateAsync({ type: "uint8array" })));
      expect(messages(r, "error")).toEqual([
        "Unsafe entry path: ../../evil.txt",
        "Missing content.xml"
      ]);
    });

    it("keeps ids as written: 01 and 1 are different, 0 is an id", async () => {
      const r = await validate(
        contentXml([
          { id: "0", block: "01", idevice: "1" },
          { id: "1.0", block: "0x10", idevice: "16" }
        ])
      );
      expect([r.ok, messages(r, "error")]).toEqual([true, []]);
    });

    it("warns about jsonProperties that is not JSON, without failing the project", async () => {
      const r = await validate(
        contentXml([{ id: "p1", block: "b1", idevice: "i1", json: '{"a":"cut' }])
      );
      expect(r.ok).toBe(true);
      expect(messages(r, "warning")).toContain("iDevice i1: jsonProperties is not valid JSON");
      // Without an id, the iDevice is named by its position.
      const anonymous = await validate(
        contentXml([{ id: "p1", block: "b1", idevice: "", json: '{"a":"cut' }])
      );
      expect(messages(anonymous, "warning")).toContain(
        "iDevice #1: jsonProperties is not valid JSON"
      );
    });
  });

  it("passes a freshly-converted .elpx", async () => {
    const bytes = await makeH5pZip({ mainLibrary: "H5P.Text", content: { text: "hi" } });
    const result = await convert([{ kind: "h5p-bytes", data: bytes, filename: "a.h5p" }]);
    const r = await validateElpx(result.elpx);
    expect(r.ok).toBe(true);
    expect(r.stats.pages).toBeGreaterThan(0);
    expect(r.stats.iDevices).toBeGreaterThan(0);
  });
});
