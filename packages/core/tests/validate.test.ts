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

    it("accepts a reference to a file of the package outside content/resources/", async () => {
      expect(
        await project(`<script src="${R}/libs/tool.js"></script>`, "", ["libs/tool.js"])
      ).toEqual([]);
    });

    it("keeps a path that is not percent-encoding as written", async () => {
      expect(
        await project(`<img src="${R}/100%.png">`, "", ["content/resources/100%.png"])
      ).toEqual([]);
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
