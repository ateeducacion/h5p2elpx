import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";

export type ValidationIssue = { level: "error" | "warning"; message: string };
export type ValidationResult = {
  ok: boolean;
  issues: ValidationIssue[];
  stats: { pages: number; iDevices: number; resources: number };
};

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CONTEXT = "{{context_path}}/";

/**
 * Entry names exactly as stored in the ZIP's central directory. JSZip resolves "../" away from the
 * names it exposes and keeps only one entry per resolved name, so an unsafe entry followed by a safe
 * one with the same resolved name would be invisible through it.
 * ponytail: classic central directory only; a ZIP64 archive yields no names (add ZIP64 if needed).
 */
function storedEntryNames(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return [];
  const names: string[] = [];
  const utf8 = new TextDecoder();
  let p = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0 && p + 46 <= data.length; n--) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(p + 28, true);
    names.push(utf8.decode(data.subarray(p + 46, p + 46 + nameLength)));
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return names;
}

/** An id element that is absent or empty; "0" is an id. */
const noId = (id: unknown): boolean => id === undefined || id === null || String(id) === "";

/** An entry that would be written outside the folder it is extracted to: absolute, or climbing with "..". */
const UNSAFE_PATH = /^([/\\]|[a-z]:)|(^|[/\\])\.\.([/\\]|$)/i;

/** Text of an HTML attribute value or text node: the entities a browser or an editor writes, decoded. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (whole, name: string) => {
    const n = name.toLowerCase();
    if (n.startsWith("#x")) return String.fromCodePoint(Number.parseInt(n.slice(2), 16));
    if (n.startsWith("#")) return String.fromCodePoint(Number.parseInt(n.slice(1), 10));
    return { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " }[n] ?? whole;
  });
}

/**
 * Resource references in a piece of HTML, as written (not yet decoded). A whole attribute value is one
 * reference, so names with spaces, parentheses or apostrophes (as the ADC converter writes them) stay
 * whole; inside a value, `url(…)` in a style is read too. Text outside attributes (game data, JSON in
 * a script) has no delimiter of its own, so there a reference ends at a quote, a space or markup.
 */
function referencesInHtml(html: string, out: string[]): void {
  const values: string[] = [];
  const text = html.replace(
    /\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    (_all, name: string, dq?: string, sq?: string) => {
      const value = decodeEntities(dq ?? sq ?? "");
      // "small.png 1x, big.png 2x": each address ends at a space.
      if (name.toLowerCase() === "srcset")
        values.push(...(value.match(/[^\s,]\S*[^\s,](?=[\s,]|$)/g) ?? []));
      else values.push(value);
      return " ";
    }
  );
  for (const value of values) {
    const v = value.trim();
    if (v.startsWith(CONTEXT) || v.startsWith("content/resources/")) {
      out.push(v);
      continue;
    }
    for (const m of v.matchAll(/url\(\s*(["']?)(\{\{context_path\}\}\/.*?)\1\s*\)/g))
      out.push(m[2] ?? "");
  }
  for (const m of decodeEntities(text).matchAll(/\{\{context_path\}\}\/[^"'\s<>\\]+/g))
    out.push(m[0]);
}

/** Resource references in jsonProperties: every string value read as a reference or as HTML. */
function referencesInJson(raw: string, out: string[]): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Damaged JSON: read it as text, with a quote ending each reference.
    for (const m of raw.matchAll(/\{\{context_path\}\}\/[^"'\s<>\\]+/g)) out.push(m[0]);
    return;
  }
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.trim().startsWith(CONTEXT)) out.push(value.trim());
      else if (value.includes(CONTEXT)) referencesInHtml(value, out);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(parsed);
}

/**
 * The package paths a reference may point at: as written and percent-decoded, without a query string
 * or fragment. `{{context_path}}/<path>` is `content/resources/<path>` unless the path already starts
 * there (the long form eXeLearning writes), as the HTML export maps it.
 */
function resourceCandidates(reference: string): string[] {
  const path = reference.replace(/[?#].*$/s, "");
  const bare = path.startsWith(CONTEXT) ? path.slice(CONTEXT.length) : path;
  const resource = bare.startsWith("content/resources/") ? bare : `content/resources/${bare}`;
  let decoded = resource;
  try {
    decoded = decodeURIComponent(resource);
  } catch {
    // Not percent-encoding ("100%"): only the name as written.
  }
  return decoded === resource ? [resource] : [decoded, resource];
}

export async function validateElpx(data: Uint8Array): Promise<ValidationResult> {
  const issues: ValidationIssue[] = [];
  const stats = { pages: 0, iDevices: 0, resources: 0 };

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data, { checkCRC32: true });
  } catch (err) {
    return {
      ok: false,
      issues: [{ level: "error", message: `Not a valid ZIP: ${(err as Error).message}` }],
      stats
    };
  }

  // A folder whose contents are already reported adds nothing (zippers store the parents too).
  const names = storedEntryNames(data);
  const unsafe = names.filter((name) => UNSAFE_PATH.test(name));
  for (const name of unsafe) {
    if (!(name.endsWith("/") && unsafe.some((other) => other !== name && other.startsWith(name)))) {
      issues.push({ level: "error", message: `Unsafe entry path: ${name}` });
    }
  }

  // Which of the two is read depends on the reader.
  for (const name of new Set(names.filter((n, i) => names.indexOf(n) !== i))) {
    issues.push({ level: "error", message: `Repeated entry: ${name}` });
  }

  const contentXml = zip.file("content.xml");
  if (!contentXml) {
    issues.push({ level: "error", message: "Missing content.xml" });
    return { ok: false, issues, stats };
  }
  if (!zip.file("content.dtd")) {
    issues.push({ level: "warning", message: "Missing content.dtd" });
  }
  if (!zip.file("index.html")) {
    issues.push({ level: "warning", message: "Missing index.html" });
  }
  const screenshot = zip.file("screenshot.png");
  if (!screenshot) {
    issues.push({ level: "warning", message: "Missing screenshot.png" });
  } else {
    const bytes = new Uint8Array(await screenshot.async("arraybuffer"));
    const magicOk = PNG_MAGIC.every((b, i) => bytes[i] === b);
    if (!magicOk) {
      issues.push({ level: "error", message: "screenshot.png is not a valid PNG (magic bytes)" });
    }
  }

  let xml: string;
  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(await contentXml.async("uint8array"));
  } catch {
    issues.push({ level: "error", message: "content.xml is not valid UTF-8" });
    return { ok: false, issues, stats };
  }
  // XMLParser recovers what it can from a damaged document; eXeLearning refuses to open one.
  // fast-xml-validator is what fast-xml-parser 5 points to now that its own XMLValidator is deprecated.
  try {
    SyntaxValidator.validate(xml);
  } catch (err) {
    // The thrown ValidationError carries the line; the class itself is not exported at runtime.
    const line = (err as { line?: unknown }).line;
    const where = typeof line === "number" ? ` (line ${line})` : "";
    issues.push({
      level: "error",
      message: `content.xml is not well-formed: ${(err as Error).message}${where}`
    });
    return { ok: false, issues, stats };
  }
  let parsed: any;
  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      // Ids stay as written: "01" and "1" are different ids, and "0" is one.
      parseTagValue: false
    });
    parsed = parser.parse(xml);
  } catch (err) {
    issues.push({
      level: "error",
      message: `content.xml is not well-formed: ${(err as Error).message}`
    });
    return { ok: false, issues, stats };
  }

  const root = parsed?.ode;
  if (!root) {
    issues.push({ level: "error", message: "content.xml has no <ode> root element" });
    return { ok: false, issues, stats };
  }

  const navStructures = toArray(root?.odeNavStructures?.odeNavStructure);
  stats.pages = navStructures.length;
  if (navStructures.length === 0) {
    issues.push({ level: "error", message: "Project has no pages (odeNavStructures is empty)" });
  }

  const referencedPaths: string[] = [];
  const pageIds = new Set<string>();
  const seenIds = new Map<string, string>();
  /** Pages, blocks and iDevices share one id space: links and navigation go by id. */
  const claimId = (kind: string, id: unknown): void => {
    if (noId(id)) return;
    const key = String(id);
    const first = seenIds.get(key);
    if (first) {
      const article = /^[aeiou]/i.test(first) ? "an" : "a";
      issues.push({
        level: "error",
        message: `Duplicate id: ${kind} ${key} is already the id of ${article} ${first}`
      });
    } else seenIds.set(key, kind);
  };
  for (const page of navStructures) {
    if (noId(page.odePageId)) {
      issues.push({ level: "error", message: "Page missing odePageId" });
      continue;
    }
    pageIds.add(String(page.odePageId));
    claimId("page", page.odePageId);
    const pagStructures = toArray(page?.odePagStructures?.odePagStructure);
    for (const block of pagStructures) {
      if (noId(block.odeBlockId)) {
        issues.push({ level: "error", message: "Block missing odeBlockId" });
      }
      claimId("block", block.odeBlockId);
      if (String(block.odePageId) !== String(page.odePageId)) {
        issues.push({
          level: "error",
          message: `Block odePageId ${block.odePageId} does not match parent page ${page.odePageId} (lockstep)`
        });
      }
      const components = toArray(block?.odeComponents?.odeComponent);
      for (const comp of components) {
        stats.iDevices += 1;
        for (const k of ["odePageId", "odeBlockId", "odeIdeviceId", "odeIdeviceTypeName"]) {
          if (comp[k] === undefined || comp[k] === "") {
            issues.push({ level: "error", message: `iDevice missing ${k}` });
          }
        }
        if (String(comp.odePageId) !== String(page.odePageId)) {
          issues.push({
            level: "error",
            message: `Component odePageId ${comp.odePageId} does not match parent page ${page.odePageId} (lockstep)`
          });
        }
        if (String(comp.odeBlockId) !== String(block.odeBlockId)) {
          issues.push({
            level: "error",
            message: `Component odeBlockId ${comp.odeBlockId} does not match parent block ${block.odeBlockId} (lockstep)`
          });
        }
        if (comp.odeComponentsOrder === undefined) {
          issues.push({ level: "error", message: "iDevice missing odeComponentsOrder" });
        }
        claimId("iDevice", comp.odeIdeviceId);
        const html = typeof comp.htmlView === "string" ? comp.htmlView : "";
        const jsonProps = typeof comp.jsonProperties === "string" ? comp.jsonProperties : "";
        if (jsonProps.trim() !== "") {
          try {
            JSON.parse(jsonProps);
          } catch {
            // eXeLearning keeps it verbatim, so the project opens with a damaged iDevice.
            issues.push({
              level: "warning",
              message: `iDevice ${noId(comp.odeIdeviceId) ? `#${stats.iDevices}` : comp.odeIdeviceId}: jsonProperties is not valid JSON`
            });
          }
        }
        referencesInHtml(html, referencedPaths);
        referencesInJson(jsonProps, referencedPaths);
      }
    }
  }

  // Validate parent-page references
  for (const page of navStructures) {
    const parent = String(page.odeParentPageId ?? "");
    if (parent && !pageIds.has(parent)) {
      issues.push({
        level: "warning",
        message: `Page ${page.odePageId} has odeParentPageId ${parent} but no such page exists`
      });
    }
  }

  // A page that never reaches the top: eXeLearning drops it, and the pages under it.
  const parentOf = new Map<string, string>(
    navStructures.map((page) => [String(page.odePageId ?? ""), String(page.odeParentPageId ?? "")])
  );
  for (const id of pageIds) {
    const above = new Set<string>();
    let at = id;
    while (pageIds.has(at) && !above.has(at)) {
      above.add(at);
      at = parentOf.get(at) ?? "";
    }
    if (above.has(at))
      issues.push({ level: "error", message: `Page ${id} is in a cycle of pages` });
  }

  const resourcePaths = new Set<string>();
  zip.forEach((p, f) => {
    if (!f.dir) resourcePaths.add(p);
    if (!f.dir && p.startsWith("content/resources/")) stats.resources += 1;
  });

  const missing = new Set<string>();
  for (const ref of referencedPaths) {
    const candidates = resourceCandidates(ref);
    if (!candidates.some((path) => resourcePaths.has(path))) missing.add(candidates[0] as string);
  }
  for (const resource of missing) {
    issues.push({ level: "warning", message: `Referenced resource not found: ${resource}` });
  }

  const ok = !issues.some((i) => i.level === "error");
  return { ok, issues, stats };
}

function toArray<T>(x: T | T[] | undefined): T[] {
  if (x === undefined) return [];
  return Array.isArray(x) ? x : [x];
}
