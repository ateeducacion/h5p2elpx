import type { ElpxProject } from "./model.ts";
import { buildContentXml, CONTENT_DTD } from "./content-xml.ts";
import { loadTemplate } from "./template.ts";
import { DEFAULT_SCREENSHOT_PNG } from "./assets/default-screenshot.ts";
import { buildExportHtmlFiles } from "./html-export.ts";
import { addFile, writeZip, type Zip } from "../utils/zip.ts";

/** Iterate every iDevice typeName that appears in the project. */
function collectUsedIdeviceTypes(project: ElpxProject): Set<string> {
  const out = new Set<string>();
  for (const page of project.pages) {
    for (const block of page.blocks) {
      for (const idev of block.iDevices) out.add(idev.typeName);
    }
  }
  return out;
}

/**
 * Drop every `idevices/<X>/...` entry whose X isn't in `keep`. The
 * template we clone ships all ~43 iDevice runtimes (~4 MB); a real
 * conversion usually only uses 2–5 of them, so this saves ~3 MB
 * uncompressed on a typical .elpx and matches what eXeLearning does
 * itself on export.
 */
function pruneIdevices(zip: Zip, keep: Set<string>) {
  // Match both files (`idevices/X/...`) and the bare dir entry (`idevices/X/`)
  // so we don't leave ghost folder records in the ZIP listing.
  for (const path of zip.keys()) {
    const m = path.match(/^idevices\/([^/]+)(?:\/|$)/);
    if (m && !keep.has(m[1]!)) zip.delete(path);
  }
}

/**
 * Swap the active theme by copying every file from `themes/<name>/...`
 * to `theme/...`, then removing the entire `themes/` staging area.
 * Falls back to a no-op when the template doesn't stage the requested
 * theme (i.e. the template was built single-theme).
 */
function applyTheme(zip: Zip, themeName: string): boolean {
  const stagingPrefix = `themes/${themeName}/`;
  const filesUnder = (prefix: string) =>
    [...zip.keys()].filter((path) => !path.endsWith("/") && path.startsWith(prefix));
  const stagedPaths = filesUnder(stagingPrefix);
  if (stagedPaths.length === 0) return false;

  // Wipe the current theme/ dir and copy the chosen one over.
  for (const p of filesUnder("theme/")) zip.delete(p);

  for (const src of stagedPaths) {
    const rel = src.slice(stagingPrefix.length);
    addFile(zip, `theme/${rel}`, zip.get(src)!.bytes());
  }
  // Drop the entire themes/ staging dir — no need to ship the
  // unselected themes.
  for (const p of filesUnder("themes/")) zip.delete(p);
  return true;
}

export type WriteElpxOptions = {
  /**
   * Bytes of an eXeLearning `.elpx` to use as the base. The writer strips
   * the template's nav structures and rebuilds them from the project, but
   * keeps the template's theme/, libs/, html/, idevices/, index.html, etc.
   *
   * Strongly recommended — without it, the produced .elpx will not open
   * cleanly in eXeLearning (no theme, no idevice runtime). If omitted, the
   * writer falls back to a bare-bones ZIP containing only content.xml +
   * content.dtd + screenshot.png + the project resources.
   */
  templateBytes?: Uint8Array;
  originalH5pPackages?: Array<{ name: string; data: Uint8Array }>;
  /** Custom screenshot.png bytes (PNG required). Defaults to a 1×1 placeholder. */
  screenshotBytes?: Uint8Array;
  /** Theme to apply (must be staged under themes/<name>/ in the template). */
  theme?: string;
  /** Generate search_index.js and link it from pages. Default true. */
  enableSearch?: boolean;
  /** Add MathJax v3 CDN script tag to pages. Default false. */
  enableMathJax?: boolean;
};

export async function writeElpx(
  project: ElpxProject,
  options: WriteElpxOptions = {}
): Promise<Uint8Array> {
  const zip = loadTemplate(options.templateBytes);

  // Always overwrite content.xml + content.dtd with our generated ones —
  // the template's nav structures don't apply to the converted project.
  const xml = buildContentXml(project, { theme: options.theme });
  addFile(zip, "content.xml", xml);
  addFile(zip, "content.dtd", CONTENT_DTD);

  clearGeneratedHtml(zip);
  for (const file of buildExportHtmlFiles(project, {
    enableSearch: options.enableSearch,
    enableMathJax: options.enableMathJax
  })) {
    addFile(zip, file.path, file.contents);
  }

  // Ship only the iDevice runtimes that actually appear in the project.
  pruneIdevices(zip, collectUsedIdeviceTypes(project));

  // Apply chosen theme (if the template stages multiple). Always drop
  // the themes/ staging dir so it doesn't ship unselected themes.
  if (options.theme) applyTheme(zip, options.theme);
  dropThemesStagingIfPresent(zip);

  // Always ensure a root-level screenshot.png exists. eXeLearning v4
  // requires the first 8 bytes to be the PNG magic signature.
  if (!zip.has("screenshot.png")) {
    addFile(zip, "screenshot.png", options.screenshotBytes ?? DEFAULT_SCREENSHOT_PNG);
  } else if (options.screenshotBytes) {
    addFile(zip, "screenshot.png", options.screenshotBytes);
  }

  for (const res of project.resources) {
    addFile(zip, res.path, res.data);
  }

  if (options.originalH5pPackages) {
    for (const { name, data } of options.originalH5pPackages) {
      addFile(zip, `content/resources/original/${name}`, data);
    }
  }

  return writeZip(zip);
}

function clearGeneratedHtml(zip: Zip) {
  zip.delete("index.html");
  zip.delete("search_index.js");
  zip.delete("libs/elpx-manifest.js");
  for (const path of zip.keys()) {
    if (/^html\/[^/]+\.html$/i.test(path)) zip.delete(path);
  }
}

function dropThemesStagingIfPresent(zip: Zip): void {
  for (const path of zip.keys()) if (path.startsWith("themes/")) zip.delete(path);
}
