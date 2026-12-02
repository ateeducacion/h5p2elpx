import type { H5PPackage } from "../h5p/h5p-types.ts";
import { readH5p } from "../h5p/read-h5p.ts";
import { normalizePackage } from "../normalize/normalize.ts";
import type { NormalizedNode, NormalizedSlideDeckNode } from "../normalize/nodes.ts";
import { AssetCollector, buildUrlRewriters } from "../h5p/asset-extractor.ts";
import { readAdc } from "../adc/read-adc.ts";
import type { AdcPackage } from "../adc/types.ts";
import { planAdcAssets } from "../adc/asset-plan.ts";
import { normalizeAdcPackage } from "../normalize/normalize-adc.ts";
import { rewriteUrls, sanitizeHtml, escapeHtml } from "../utils/html.ts";
import { buildVideoEmbed } from "../utils/embed.ts";
import { buildCpSlideHtml } from "./cp-slide-html.ts";
import { libraryRefString } from "../h5p/library-ref.ts";
import {
  buildTextIdevice,
  buildCaseStudyIdevice,
  buildUnsupportedIdevice,
  buildTrueOrFalseIdevice,
  buildFormIdevice,
  buildFlipcardsIdevice,
  buildCrosswordIdevice,
  buildInteractiveVideoIdevice,
  buildBeforeAfterIdevice,
  buildExternalWebsiteIdevice,
  buildWordSearchIdevice,
  buildMapIdevice,
  blanksToFill,
  type FormQuestion,
  type SelectionQuestion
} from "../exe/idevices/index.ts";
import { newBlockId, newPageId, newProjectId } from "../exe/ids.ts";
import type { ElpxBlock, ElpxIdevice, ElpxPage, ElpxProject, ElpxResource } from "../exe/model.ts";
import { writeElpx } from "../exe/elpx-writer.ts";
import { DEFAULT_OPTIONS, type ConversionOptions } from "./conversion-options.ts";
import { TOOL_VERSION } from "../version.ts";
import {
  emptyReport,
  type ConversionActivityReport,
  type ConversionReport,
  type UnsupportedItemReport
} from "../report/conversion-report.ts";

export type ConvertInput =
  | { kind: "h5p-bytes"; data: Uint8Array; filename: string }
  | { kind: "h5p-package"; pkg: H5PPackage }
  /** Unknown ZIP — sniffed at convert time (ADC zip/scorm/xapi/local/native,
   *  falling back to H5P). Use this from CLI/web entry points where the user
   *  may drop either format. */
  | { kind: "zip-bytes"; data: Uint8Array; filename: string }
  | { kind: "adc-bytes"; data: Uint8Array; filename: string }
  | { kind: "adc-package"; pkg: AdcPackage };

export type ConvertResult = {
  elpx: Uint8Array;
  report: ConversionReport;
  project: ElpxProject;
};

/**
 * Intermediate conversion result: a fully built `ElpxProject` and report
 * without writing an `.elpx` ZIP. Shared by H5P and ADC inputs.
 *
 * Use {@link convert} when you need `.elpx` bytes, or
 * {@link importH5pAsElpx} for the stable browser H5P import API.
 */
export type ConvertToProjectResult = {
  project: ElpxProject;
  report: ConversionReport;
  /**
   * Original H5P package bytes to embed under
   * `content/resources/original/` when writing the ZIP. Only populated
   * when `includeOriginalH5p` is true.
   */
  originalH5pPackages?: Array<{ name: string; data: Uint8Array }>;
  /** Options after merging with {@link DEFAULT_OPTIONS}. */
  options: ConversionOptions;
};

/**
 * Build an `ElpxProject` and `ConversionReport` from H5P and/or ADC inputs
 * without writing an `.elpx` ZIP.
 *
 * This is the shared lower-level pipeline for both H5P and ADC. The
 * high-level browser API {@link importH5pAsElpx} wraps it with H5P-only
 * defaults and template requirements. Prefer this name over the H5P-only
 * alias when the host may also feed ADC bundles.
 */
export async function convertToElpxProject(
  inputs: ConvertInput[],
  partial: Partial<ConversionOptions> = {}
): Promise<ConvertToProjectResult> {
  const opts: ConversionOptions = { ...DEFAULT_OPTIONS, ...partial };
  const report = emptyReport([]);
  const assets = new AssetCollector();
  const originals: Array<{ name: string; data: Uint8Array }> = [];

  // Resolve every input up-front so we can derive a sensible project title /
  // language from the first one when the caller didn't pass --title / --lang.
  const resolvedInputs = await Promise.all(inputs.map((i) => resolveInput(i, opts)));
  const firstResolved = resolvedInputs[0];

  const project: ElpxProject = {
    id: newProjectId(),
    title: opts.title ?? firstResolved?.title ?? "Imported content",
    language: opts.language ?? firstResolved?.language,
    pages: [],
    resources: []
  };

  let singlePage: ElpxPage | null = null;
  if (opts.layout === "blocks") {
    singlePage = {
      id: newPageId(),
      title: project.title,
      order: 0,
      blocks: []
    };
    project.pages.push(singlePage);
  }

  const adcResources: ElpxResource[] = [];
  const h5pActivities: Array<{ pkg: H5PPackage; activityReport: ConversionActivityReport }> = [];

  for (const resolved of resolvedInputs) {
    const sourceFile = resolved.sourceFile;
    report.input.files.push(sourceFile);

    const activityReport: ConversionActivityReport = {
      sourceFile,
      title: resolved.title,
      mainLibrary: resolved.mainLibrary,
      status: "converted",
      mappedTo: [],
      unsupportedItems: [],
      warnings: [],
      errors: []
    };

    let forHtml: (src: string) => string;
    let forJson: (src: string) => string;
    let ast: NormalizedNode;

    if (resolved.kind === "h5p") {
      const pkg = resolved.pkg;
      // Plan all asset paths up-front so the URL rewriter resolves both
      // htmlView and jsonProperties URLs consistently.
      for (const asset of pkg.assets) assets.add(pkg, asset);
      const perPkg = assets.perPackage(pkg);
      const rewriters = buildUrlRewriters(perPkg);
      forHtml = rewriters.forHtml;
      forJson = rewriters.forJson;

      if (opts.includeOriginalH5p && pkg.rawH5p) {
        originals.push({
          name: `${sourceFile.replace(/\.h5p$/i, "") || "package"}.h5p`,
          data: pkg.rawH5p
        });
      }
      ast = normalizePackage(pkg);
      h5pActivities.push({ pkg, activityReport });
    } else {
      const plan = planAdcAssets(resolved.pkg);
      adcResources.push(...plan.resources);
      forHtml = plan.toUrl;
      forJson = plan.toUrl;
      ast = normalizeAdcPackage(resolved.pkg, { coverStyle: opts.coverStyle ?? "rich" });
    }

    const ctx: BuildCtx = {
      forHtml,
      forJson,
      activityReport,
      options: opts
    };

    let hostPage: ElpxPage;
    if (opts.layout === "blocks") {
      hostPage = singlePage!;
    } else {
      hostPage = {
        id: newPageId(),
        title: resolved.title || sourceFile,
        order: project.pages.length,
        blocks: []
      };
      project.pages.push(hostPage);
    }

    emitNode(ast, project, hostPage, ctx);

    if (resolved.kind === "adc" && opts.layout !== "blocks") {
      promoteAdcCover(project, hostPage);
    }

    const unsupportedCount = activityReport.unsupportedItems.length;
    if (unsupportedCount > 0) {
      activityReport.status = activityReport.mappedTo!.length > 0 ? "partial" : "unsupported";
    }
    report.summary.totalActivities += 1;
    if (activityReport.status === "converted") report.summary.converted += 1;
    else if (activityReport.status === "partial") report.summary.partiallyConverted += 1;
    else if (activityReport.status === "unsupported") report.summary.unsupported += 1;
    report.summary.warnings += activityReport.warnings.length;
    report.summary.errors += activityReport.errors.length;
    report.activities.push(activityReport);
  }

  if (opts.strict && report.summary.unsupported + report.summary.partiallyConverted > 0) {
    const list = report.activities
      .flatMap((a) => a.unsupportedItems.map((u) => `- ${u.sourceType}: ${u.reason}`))
      .join("\n");
    throw new Error(`Strict mode: conversion contains unsupported H5P content.\n${list}`);
  }

  // An H5P asset the converted project never refers to is something the target iDevice cannot show
  // (a slide background, a book cover, a player config): don't copy it, and say so in the report.
  const dropped = dropUnreferencedAssets(project, h5pActivities, assets);
  report.summary.warnings += dropped;

  // Materialise the asset plan into the elpx resources list. H5P assets
  // go through the AssetCollector (which dedupes across packages); ADC
  // assets are pre-planned per package and appended verbatim.
  const resources: ElpxResource[] = assets
    .all()
    .filter((e) => !e.dropped)
    .map((e) => ({
      path: e.outPath,
      data: e.data,
      mimeType: e.mimeType
    }));
  resources.push(...adcResources);
  project.resources = resources;

  return {
    project,
    report,
    originalH5pPackages: opts.includeOriginalH5p ? originals : undefined,
    options: opts
  };
}

/**
 * Mark the planned H5P assets that nothing in the project refers to as dropped, and add a warning
 * naming each to the activity it came from. Returns how many were dropped.
 */
function dropUnreferencedAssets(
  project: ElpxProject,
  activities: Array<{ pkg: H5PPackage; activityReport: ConversionActivityReport }>,
  assets: AssetCollector
): number {
  const text = project.pages
    .flatMap((p) => p.blocks.flatMap((b) => b.iDevices))
    .map(
      (d) =>
        `${d.htmlView}\n${typeof d.jsonProperties === "string" ? d.jsonProperties : JSON.stringify(d.jsonProperties ?? "")}`
    )
    .join("\n");
  let dropped = 0;
  for (const { pkg, activityReport } of activities) {
    for (const entry of assets.perPackage(pkg).values()) {
      const rel = entry.outPath.replace(/^content\/resources\//, "");
      const used = new RegExp(`/${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`).test(
        text
      );
      if (used || entry.dropped) continue;
      entry.dropped = true;
      dropped += 1;
      activityReport.warnings.push(`Not used by the converted activity, so not copied: ${rel}`);
    }
  }
  return dropped;
}

/**
 * Alias of {@link convertToElpxProject} kept for issue #34 naming.
 * Despite the H5P-oriented name, this function accepts the same mixed
 * H5P/ADC {@link ConvertInput} union as the generic pipeline.
 */
export const convertH5pToElpxProject = convertToElpxProject;

/**
 * Full conversion: build the project then write an `.elpx` ZIP.
 * Compatibility wrapper over {@link convertToElpxProject} + {@link writeElpx}.
 * Template bytes remain optional here (bare ZIP fallback) so CLI/web
 * callers keep their existing behaviour; the browser H5P wrapper requires
 * a template explicitly.
 */
export async function convert(
  inputs: ConvertInput[],
  partial: Partial<ConversionOptions> = {}
): Promise<ConvertResult> {
  const conversion = await convertToElpxProject(inputs, partial);
  const elpx = await writeElpx(conversion.project, {
    templateBytes: conversion.options.templateBytes,
    originalH5pPackages: conversion.originalH5pPackages,
    theme: conversion.options.theme,
    enableSearch: conversion.options.enableSearch,
    enableMathJax: conversion.options.enableMathJax
  });
  return {
    elpx,
    report: conversion.report,
    project: conversion.project
  };
}

type BuildCtx = {
  forHtml: (src: string) => string;
  forJson: (src: string) => string;
  activityReport: ConversionActivityReport;
  options: ConversionOptions;
  /** Sticky flag set when emitting children of a `teacherOnly` container.
   *  Every block (and every iDevice) created while it is true picks up the
   *  eXe `teacherOnly` mark, so each emitted block matches the ADC
   *  `teacherContent` semantics regardless of the iDevice type. */
  teacherOnly?: boolean;
  /** When set, leaf-iDevice emitters route their new iDevice into this
   *  existing block instead of creating a fresh one. Used to group every
   *  iDevice produced from one ADC `teacherContent` container into a
   *  single eXe block so the teacher-only box is one cohesive unit. */
  currentBlock?: ElpxBlock;
};

function newBlock(
  page: ElpxPage,
  ctx?: { teacherOnly?: boolean; currentBlock?: ElpxBlock }
): ElpxBlock {
  if (ctx?.currentBlock && ctx.currentBlock.pageId === page.id) return ctx.currentBlock;
  const block: ElpxBlock = {
    id: newBlockId(),
    pageId: page.id,
    order: page.blocks.length,
    iDevices: []
  };
  if (ctx?.teacherOnly) block.teacherOnly = true;
  page.blocks.push(block);
  return block;
}

function addIdevice(block: ElpxBlock, idev: ElpxIdevice) {
  idev.order = block.iDevices.length;
  block.iDevices.push(idev);
}

function emitNode(
  node: NormalizedNode,
  project: ElpxProject,
  hostPage: ElpxPage,
  ctx: BuildCtx
): void {
  switch (node.kind) {
    case "text": {
      const html = rewriteUrls(sanitizeHtml(node.html), ctx.forHtml);
      // Skip text iDevices that sanitise to nothing — those would show up
      // as empty boxes in the editor (frequent in ADC exports whose
      // `panel`/`accordion` containers wrap empty placeholders).
      if (!hasVisibleContent(html)) return;
      const block = newBlock(hostPage, ctx);
      addIdevice(
        block,
        buildTextIdevice({
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title,
          html
        })
      );
      ctx.activityReport.mappedTo!.push("text");
      return;
    }
    case "image": {
      const block = newBlock(hostPage, ctx);
      const src = ctx.forHtml(node.src);
      const html = `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(node.alt ?? "")}" />${
        node.caption ? `<figcaption>${escapeHtml(node.caption)}</figcaption>` : ""
      }</figure>`;
      addIdevice(
        block,
        buildTextIdevice({
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title ?? "Image",
          html
        })
      );
      ctx.activityReport.mappedTo!.push("text(image)");
      return;
    }
    case "audio": {
      const block = newBlock(hostPage, ctx);
      const src = ctx.forHtml(node.src);
      const html = `<audio controls src="${escapeHtml(src)}"></audio>`;
      addIdevice(
        block,
        buildTextIdevice({
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title ?? "Audio",
          html
        })
      );
      ctx.activityReport.mappedTo!.push("text(audio)");
      return;
    }
    case "video": {
      const block = newBlock(hostPage, ctx);
      const src = ctx.forHtml(node.src);
      const poster = node.poster ? ctx.forHtml(node.poster) : undefined;
      const html = buildVideoEmbed(src, poster ? { poster } : {});
      addIdevice(
        block,
        buildTextIdevice({
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title ?? "Video",
          html
        })
      );
      ctx.activityReport.mappedTo!.push("text(video)");
      return;
    }
    case "question": {
      const block = newBlock(hostPage, ctx);
      if (node.questionType === "truefalse" && node.answers) {
        const trueCorrect = !!node.answers.find((a) => a.text?.toLowerCase() === "true")?.correct;
        let questionHtml = rewriteUrls(node.prompt, ctx.forHtml);
        if (node.media?.src) {
          const src = ctx.forHtml(node.media.src);
          const alt = escapeHtml(node.media.alt ?? "");
          questionHtml = `<figure><img src="${escapeHtml(src)}" alt="${alt}" /></figure>${questionHtml}`;
        }
        addIdevice(
          block,
          buildTrueOrFalseIdevice({
            language: project.language,
            pageId: hostPage.id,
            blockId: block.id,
            order: 0,
            questions: [
              {
                question: questionHtml,
                feedback: node.feedback ?? "",
                suggestion: "",
                solution: trueCorrect ? 1 : 0
              }
            ]
          })
        );
        ctx.activityReport.mappedTo!.push("trueorfalse");
        return;
      }
      if (node.questionType === "multichoice" && node.answers) {
        const correctCount = node.answers.filter((a) => a.correct).length;
        const selectionType: "single" | "multiple" =
          node.selectionType ?? (correctCount > 1 ? "multiple" : "single");
        let baseText = rewriteUrls(node.prompt, ctx.forHtml);
        if (node.media?.src) {
          const src = ctx.forHtml(node.media.src);
          const alt = escapeHtml(node.media.alt ?? "");
          baseText = `<figure><img src="${escapeHtml(src)}" alt="${alt}" /></figure>${baseText}`;
        }
        const q: SelectionQuestion = {
          activityType: "selection",
          selectionType,
          baseText,
          answers: node.answers.map((a) =>
            a.feedback
              ? [
                  !!a.correct,
                  rewriteUrls(sanitizeHtml(a.text), ctx.forHtml),
                  rewriteUrls(sanitizeHtml(a.feedback), ctx.forHtml)
                ]
              : [!!a.correct, rewriteUrls(sanitizeHtml(a.text), ctx.forHtml)]
          )
        };
        addIdevice(
          block,
          buildFormIdevice({
            language: project.language,
            pageId: hostPage.id,
            blockId: block.id,
            order: 0,
            questions: [q],
            feedbackAfter: node.feedback
          })
        );
        ctx.activityReport.mappedTo!.push("form(selection)");
        return;
      }
      if (node.questionType === "blanks") {
        // node.answers carries the raw blank-text strings; convert *answer* → <u>answer</u>
        const questions: FormQuestion[] = (node.answers ?? []).map((a) =>
          blanksToFill(rewriteUrls(sanitizeHtml(a.text), ctx.forHtml))
        );
        if (questions.length === 0) {
          // sometimes the prompt itself contains *answer* markers (DragText, etc.)
          questions.push(blanksToFill(node.prompt));
        }
        let instructions = rewriteUrls(node.prompt, ctx.forHtml);
        if (node.media?.src) {
          const src = ctx.forHtml(node.media.src);
          const alt = escapeHtml(node.media.alt ?? "");
          instructions = `<figure><img src="${escapeHtml(src)}" alt="${alt}" /></figure>${instructions}`;
        }
        addIdevice(
          block,
          buildFormIdevice({
            language: project.language,
            pageId: hostPage.id,
            blockId: block.id,
            order: 0,
            questions,
            instructions
          })
        );
        ctx.activityReport.mappedTo!.push("form(fill)");
        return;
      }
      if (node.questionType === "casestudy") {
        // Open-text scenario: the learner reads the wording and either
        // writes/draws/records elsewhere. Map to the native `casestudy`
        // iDevice so eXe shows it as a "Caso práctico" with the prompt.
        const history = rewriteUrls(node.prompt, ctx.forHtml);
        const activities = (node.answers ?? []).map((a) => ({
          activity: rewriteUrls(sanitizeHtml(a.text), ctx.forHtml),
          feedback: a.feedback ? rewriteUrls(sanitizeHtml(a.feedback), ctx.forHtml) : ""
        }));
        // Derive a block title from the prompt when none was set so the
        // editor shows a meaningful name (e.g. "¿Quién es el autor?")
        // instead of empty — each open question gets its own block.
        const derivedTitle = node.title || promptToTitle(node.prompt);
        addIdevice(
          block,
          buildCaseStudyIdevice({
            pageId: hostPage.id,
            blockId: block.id,
            order: 0,
            title: derivedTitle,
            history,
            activities
          })
        );
        ctx.activityReport.mappedTo!.push("casestudy");
        return;
      }
      ctx.activityReport.unsupportedItems.push({
        sourceType: node.sourceType,
        reason: `Question type ${node.questionType} not mapped`
      });
      emitUnsupported(node.sourceType, hostPage, ctx, "Question structure could not be mapped");
      return;
    }
    case "container": {
      // `groupAsBlock`: every child emits its iDevices into a single shared
      // block (used to weld a `teacherContent` together with the next
      // public sibling so the teacher-only material lives *inside* the
      // public block as teacher-only iDevices, not as its own box).
      if (node.metadata?.groupAsBlock) {
        const block = newBlock(hostPage, ctx);
        const inner: BuildCtx = { ...ctx, currentBlock: block };
        for (const child of node.children) {
          const before = block.iDevices.length;
          emitNode(child, project, hostPage, inner);
          if (child.teacherOnly) {
            for (let i = before; i < block.iDevices.length; i++) {
              block.iDevices[i]!.teacherOnly = true;
            }
          }
        }
        if (block.iDevices.length === 0) {
          hostPage.blocks = hostPage.blocks.filter((b) => b !== block);
        }
        return;
      }
      if (node.teacherOnly && !ctx.teacherOnly) {
        // Already inside a shared block (the groupAsBlock path above): do
        // *not* open a dedicated teacher block — recurse into the existing
        // currentBlock so the teacher iDevices land alongside the public
        // ones, and the wrapping groupAsBlock loop tags them.
        if (ctx.currentBlock) {
          const inner: BuildCtx = { ...ctx, teacherOnly: true };
          for (const child of node.children) emitNode(child, project, hostPage, inner);
          return;
        }
        // Standalone teacher container (no public sibling). Group every
        // descendant iDevice into a single teacher-only block so the box
        // matches the visual unit ADC's `teacherContent` represents.
        const teacherBlock = newBlock(hostPage, { teacherOnly: true });
        const inner: BuildCtx = { ...ctx, teacherOnly: true, currentBlock: teacherBlock };
        for (const child of node.children) emitNode(child, project, hostPage, inner);
        if (teacherBlock.iDevices.length === 0) {
          hostPage.blocks = hostPage.blocks.filter((b) => b !== teacherBlock);
        }
        return;
      }
      for (const child of node.children) emitNode(child, project, hostPage, ctx);
      return;
    }
    case "slide-deck": {
      emitSlideDeck(node, project, hostPage, ctx);
      return;
    }
    case "course-presentation": {
      const preserve = ctx.options.layout === "preserve";
      node.slides.forEach((slide, idx) => {
        const slideTitle = slide.title ?? `Slide ${idx + 1}`;
        const targetPage = preserve
          ? (() => {
              const p: ElpxPage = {
                id: newPageId(),
                parentId: hostPage.id,
                title: slideTitle,
                order: project.pages.length,
                blocks: []
              };
              project.pages.push(p);
              return p;
            })()
          : hostPage;
        const block = newBlock(targetPage, ctx);
        const html = buildCpSlideHtml(slide, ctx.forHtml);
        addIdevice(
          block,
          buildTextIdevice({
            pageId: targetPage.id,
            blockId: block.id,
            order: 0,
            title: slideTitle,
            html
          })
        );
      });
      ctx.activityReport.mappedTo!.push("course-presentation");
      return;
    }
    case "slide": {
      for (const child of node.children) emitNode(child, project, hostPage, ctx);
      return;
    }
    case "page": {
      if (ctx.options.layout === "preserve") {
        const newP: ElpxPage = {
          id: newPageId(),
          parentId: hostPage.id,
          title: node.title ?? "Page",
          order: project.pages.length,
          blocks: []
        };
        project.pages.push(newP);
        for (const c of node.children) emitNode(c, project, newP, ctx);
        return;
      }
      for (const c of node.children) emitNode(c, project, hostPage, ctx);
      return;
    }
    case "crossword": {
      const block = newBlock(hostPage, ctx);
      addIdevice(
        block,
        buildCrosswordIdevice({
          language: project.language,
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title,
          words: node.entries.map((e) => ({ word: e.word, definition: e.definition }))
        })
      );
      ctx.activityReport.mappedTo!.push("crossword");
      return;
    }
    case "interactive-video": {
      const block = newBlock(hostPage, ctx);
      const src = ctx.forHtml(node.src);
      const slides = node.slides.map((s) =>
        s.type === "text"
          ? { ...s, text: rewriteUrls(sanitizeHtml(s.text), ctx.forHtml) }
          : { ...s, question: rewriteUrls(sanitizeHtml(s.question), ctx.forHtml) }
      );
      addIdevice(
        block,
        buildInteractiveVideoIdevice({
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          src,
          title: node.title,
          description: node.description,
          slides
        })
      );
      ctx.activityReport.mappedTo!.push("interactive-video");
      if (node.skippedInteractions && node.skippedInteractions.length > 0) {
        ctx.activityReport.warnings.push(
          `H5P.InteractiveVideo: dropped ${node.skippedInteractions.length} interaction(s) not mappable to eXe slides (${node.skippedInteractions.join(", ")})`
        );
      }
      return;
    }
    case "flipcards": {
      const block = newBlock(hostPage, ctx);
      addIdevice(
        block,
        buildFlipcardsIdevice({
          language: project.language,
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          mode: node.sourceType === "H5P.MemoryGame" ? 3 : 0,
          cards: node.cards.map((c) => ({
            front: { text: rewriteUrls(sanitizeHtml(c.front), ctx.forHtml) },
            back: { text: rewriteUrls(sanitizeHtml(c.back), ctx.forHtml) }
          }))
        })
      );
      ctx.activityReport.mappedTo!.push("flipcards");
      return;
    }
    case "beforeafter": {
      const block = newBlock(hostPage, ctx);
      addIdevice(
        block,
        buildBeforeAfterIdevice({
          language: project.language,
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title,
          beforeSrc: ctx.forHtml(node.before.src),
          beforeLabel: node.before.label,
          beforeAlt: node.before.alt,
          afterSrc: ctx.forHtml(node.after.src),
          afterLabel: node.after.label,
          afterAlt: node.after.alt
        })
      );
      ctx.activityReport.mappedTo!.push("beforeafter");
      return;
    }
    case "iframe": {
      const block = newBlock(hostPage, ctx);
      // Local-file sources are rewritten into asset URLs; remote URLs pass
      // through forHtml unchanged.
      const src = /^https?:\/\//i.test(node.src) ? node.src : ctx.forHtml(node.src);
      addIdevice(
        block,
        buildExternalWebsiteIdevice({
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title,
          src,
          width: node.width,
          height: node.height
        })
      );
      ctx.activityReport.mappedTo!.push("external-website");
      return;
    }
    case "hotspot-map": {
      const block = newBlock(hostPage, ctx);
      addIdevice(
        block,
        buildMapIdevice({
          language: project.language,
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title,
          instructions: node.instructions,
          imageUrl: ctx.forHtml(node.imageUrl),
          imageAlt: node.imageAlt ?? node.title,
          isQuiz: node.isQuiz,
          points: node.points
        })
      );
      ctx.activityReport.mappedTo!.push("map");
      return;
    }
    case "word-search": {
      const block = newBlock(hostPage, ctx);
      addIdevice(
        block,
        buildWordSearchIdevice({
          language: project.language,
          pageId: hostPage.id,
          blockId: block.id,
          order: 0,
          title: node.title,
          words: node.words,
          instructions: node.taskDescription
        })
      );
      ctx.activityReport.mappedTo!.push("word-search");
      return;
    }
    case "unsupported": {
      handleUnsupported(node, hostPage, ctx);
      return;
    }
  }
}

function emitSlideDeck(
  deck: NormalizedSlideDeckNode,
  project: ElpxProject,
  hostPage: ElpxPage,
  ctx: BuildCtx
): void {
  if (ctx.options.layout === "preserve") {
    for (const slide of deck.slides) {
      const slidePage: ElpxPage = {
        id: newPageId(),
        parentId: hostPage.id,
        title: slide.title ?? "Slide",
        order: project.pages.length,
        blocks: []
      };
      project.pages.push(slidePage);
      for (const child of slide.children) emitNode(child, project, slidePage, ctx);
    }
    return;
  }
  for (const slide of deck.slides) {
    for (const child of slide.children) emitNode(child, project, hostPage, ctx);
  }
}

function handleUnsupported(
  node: Extract<NormalizedNode, { kind: "unsupported" }>,
  hostPage: ElpxPage,
  ctx: BuildCtx
) {
  const item: UnsupportedItemReport = {
    sourceType: node.originalLibrary,
    reason: node.reason
  };
  ctx.activityReport.unsupportedItems.push(item);
  if (ctx.options.unsupported === "drop") return;
  if (ctx.options.unsupported === "text") {
    const block = newBlock(hostPage, ctx);
    addIdevice(
      block,
      buildTextIdevice({
        pageId: hostPage.id,
        blockId: block.id,
        order: 0,
        title: `Unsupported: ${node.originalLibrary}`,
        html: `<p><em>Unsupported H5P content: ${escapeHtml(node.originalLibrary)}</em></p>`
      })
    );
    return;
  }
  emitUnsupported(node.originalLibrary, hostPage, ctx, node.reason);
}

function emitUnsupported(library: string, hostPage: ElpxPage, ctx: BuildCtx, reason: string) {
  const block = newBlock(hostPage, ctx);
  addIdevice(
    block,
    buildUnsupportedIdevice({
      pageId: hostPage.id,
      blockId: block.id,
      order: 0,
      originalLibrary: library,
      reason
    })
  );
}

type ResolvedH5p = {
  kind: "h5p";
  pkg: H5PPackage;
  sourceFile: string;
  title: string;
  language?: string;
  mainLibrary: string;
};

type ResolvedAdc = {
  kind: "adc";
  pkg: AdcPackage;
  sourceFile: string;
  title: string;
  language?: string;
  mainLibrary: string;
};

async function resolveInput(
  input: ConvertInput,
  opts: ConversionOptions
): Promise<ResolvedH5p | ResolvedAdc> {
  if (input.kind === "h5p-bytes") {
    const pkg = await readH5p(input.data, {
      sourceFilename: input.filename,
      keepRawH5p: opts.includeOriginalH5p
    });
    return toResolvedH5p(pkg);
  }
  if (input.kind === "h5p-package") return toResolvedH5p(input.pkg);
  if (input.kind === "adc-bytes") {
    const pkg = await readAdc(input.data, { sourceFilename: input.filename });
    if (!pkg) throw new Error(`Not a recognised ADC bundle: ${input.filename}`);
    return toResolvedAdc(pkg);
  }
  if (input.kind === "adc-package") return toResolvedAdc(input.pkg);
  // "zip-bytes" — sniff ADC first, fall back to H5P.
  const adcPkg = await readAdc(input.data, { sourceFilename: input.filename });
  if (adcPkg) return toResolvedAdc(adcPkg);
  const h5p = await readH5p(input.data, {
    sourceFilename: input.filename,
    keepRawH5p: opts.includeOriginalH5p
  });
  return toResolvedH5p(h5p);
}

function toResolvedH5p(pkg: H5PPackage): ResolvedH5p {
  return {
    kind: "h5p",
    pkg,
    sourceFile: pkg.sourceFilename ?? "package.h5p",
    title: pkg.title,
    language: pkg.language,
    mainLibrary: libraryRefString(pkg.mainLibrary)
  };
}

function toResolvedAdc(pkg: AdcPackage): ResolvedAdc {
  return {
    kind: "adc",
    pkg,
    sourceFile: pkg.sourceFilename ?? "package.zip",
    title: pkg.title,
    language: pkg.language,
    mainLibrary: `ADC.${pkg.flavor}`
  };
}

/**
 * ADC projects emit their cover (`adaptCover`) as the first `kind:"page"`
 * child of the module container. With `layout=preserve` that page lands as
 * a child of the auto-created `hostPage`, which then sits as an empty
 * wrapper named after `project.titles.es` ("Pino_Ojeda (copy)", "SA - …").
 *
 * Promote the cover into the host page: copy its blocks + title onto the
 * host, re-parent its grandchildren to the host, drop the cover page from
 * the project. Net effect: the cover becomes the visible top-level page,
 * the content pages stay nested under it, and the awkward empty wrapper
 * disappears.
 *
 * Skips when the host page already has its own blocks (the cover was
 * emitted into it directly), or when there is no obvious cover child.
 */
function promoteAdcCover(project: ElpxProject, hostPage: ElpxPage): void {
  const children = project.pages
    .filter((p) => p.parentId === hostPage.id)
    .sort((a, b) => a.order - b.order);
  if (children.length === 0) return;
  // The cover is the first emitted page (lowest `order`), produced by
  // adaptCover at the head of `adaptModule`'s children.
  const cover = children[0]!;
  // Prepend the cover's blocks to the host (keeping any existing host
  // blocks — usually the popup container or other ambient content).
  const coverBlocks = cover.blocks.map((b) => ({ ...b, pageId: hostPage.id }));
  for (const b of coverBlocks) {
    for (const idev of b.iDevices) idev.pageId = hostPage.id;
  }
  hostPage.title = cover.title || hostPage.title;
  hostPage.blocks = [...coverBlocks, ...hostPage.blocks];
  hostPage.blocks.forEach((b, i) => {
    b.order = i;
  });
  // Re-parent the cover's grandchildren onto the host page first (they
  // would otherwise dangle when the cover is removed).
  for (const p of project.pages) {
    if (p.parentId === cover.id) p.parentId = hostPage.id;
  }
  project.pages = project.pages.filter((p) => p !== cover);
  // Flatten: ADC content pages display as top-level siblings of the
  // promoted cover, not nested under it. Clear `parentId` on every page
  // that was hanging off the host (the cover is already top-level since
  // it IS the host).
  for (const p of project.pages) {
    if (p.parentId === hostPage.id) p.parentId = undefined;
  }
  // Re-sequence the project's top-level pages so the host stays at 0 and
  // the rest follow in their original ADC order.
  let order = 0;
  for (const p of project.pages) {
    if (!p.parentId) p.order = order++;
  }
}

/** Derive a short, human-readable block title from a question prompt:
 *  strip HTML tags + decode common entities, then take the first sentence
 *  or 70 chars. Returns empty when the prompt has no usable text. */
function promptToTitle(prompt: string): string {
  if (!prompt) return "";
  const text = prompt
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  // Prefer the first sentence (stop at . ? ! ¿ ¡ … :) so titles stay tight.
  const m = text.match(/^([^.!?…:¿¡]+[.!?…:])\s/);
  let snippet = m ? m[1]!.trim() : text;
  // Always cap; trailing ellipsis when truncated mid-word.
  if (snippet.length > 70) snippet = `${snippet.slice(0, 67).trimEnd()}…`;
  return snippet;
}

/** Treat html as empty when stripping tags + entities yields no glyphs and
 *  the markup carries no embedded media (img/iframe/audio/video). Keeps the
 *  editor free of placeholder iDevices from empty ADC `panel`/`accordion`
 *  wrappers. */
function hasVisibleContent(html: string): boolean {
  if (!html) return false;
  if (/<(img|iframe|audio|video|svg|object|embed)\b/i.test(html)) return true;
  const text = html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&[a-z]+;/g, "")
    .trim();
  return text.length > 0;
}

export { TOOL_VERSION };
