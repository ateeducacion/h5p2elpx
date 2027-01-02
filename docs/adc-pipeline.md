# ADC — the second input format (Aula Digital Canaria / "Content")

ADC is the legacy authoring tool used across Canary Islands schools.
Despite the name "Content" it ships as `.zip` (not `.h5p`) and exposes a
component tree very different from H5P's content.json. The converter
treats ADC and H5P as **two independent input pipelines** that converge
on the same `NormalizedNode` IR and reuse the same eXe iDevice writers.
Everything below is ADC-only; H5P is unaffected.

## Repo layout for ADC

```
packages/core/src/adc/
  read-adc.ts            ── entry point: sniff a .zip and pick a reader
  sniff.ts               ── detects flavor (native vs JSON-based)
  read-adc-native.ts     ── parses native XML export (Berlin Smart-era)
  read-adc-json.ts       ── parses altia/SCORM/xAPI/local JSON export
  decompress-ntxcaf.ts   ── fallback: extract `var ntxCafCompressed`
                            from index.html (zlib + base64, no encryption)
  entities.ts            ── decodes &#xBF;/&#233; etc. fast-xml-parser misses
  asset-plan.ts          ── maps resources/<rel> → {{context_path}}/content/resources/<rel>
  types.ts               ── AdcPackage / AdcComponent / AdcFlavor

packages/core/src/normalize/normalize-adc.ts
  ── walks the AdcPackage component tree into NormalizedNode

fixtures/adc/
  sa1-native.zip, sa1-zip.zip, sa1-scorm12.zip,
  sa9-native.zip, md03-zip.zip, mercedes-zip.zip, quesada-zip.zip
```

## Two flavours of input

1. **Native** (`sa1-native.zip`): `courseInfo.xml` + `unitCourseData.json`
   - `data/<N>/lang/<lang>/<guion>.xml`. Each `data/N/` is a complete
     _revision_ of the entire module; only the one whose `rev.xml > id`
     matches `courseInfo > revision_id` is live (the others are historical
     copies and must be skipped, else every page appears N times).
2. **JSON / altia** (`sa1-zip.zip`, `sa1-scorm12.zip`, etc., plus all
   LCL1ESO / VAO1ESO SCORM bundles): plain `project.json` + `components.json`.
   The five subflavours (`zip`, `scorm12`, `scorm2004`, `xapi`, `local`)
   carry **the same** payload and only differ in the manifest wrapper
   (`imsmanifest.xml`, `tincan.xml`, none).

`readAdc(bytes)` sniffs and dispatches; both readers return the same
`AdcPackage { flavor, title, language, components, rootId, assets }`
shape. The downstream code never sees the difference.

## Components → NormalizedNode (ADC adapter table)

Adapter dispatch lives in `dispatch()` in `normalize-adc.ts`. Roughly:

| ADC component                                                                                                                            | Mapped to                                                        | Notes                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `module`                                                                                                                                 | `kind: "container"`                                              | the root wrapper                                                             |
| `pageContent` (first child of `pageBlock`)                                                                                               | `kind: "page"` via `adaptCover`                                  | rich portada: bg image + title + index2 + author text                        |
| `pageContent` (rest)                                                                                                                     | `kind: "page"` via `adaptPageContent`                            | title from `properties.title` (plain text), not `title3Html` (theme banner)  |
| `footerPageBlock`                                                                                                                        | trailing `kind: "page"` "Créditos y descargas"                   | with an attribution iDevice (project name + source filename + license note)  |
| `text`, `creditsImage`                                                                                                                   | `kind: "text"`                                                   | empty-after-sanitise nodes are dropped                                       |
| `image`                                                                                                                                  | `kind: "image"`                                                  | src from `resourceProperties.srcName.url` or plain `srcName`/`srcImage`      |
| `allTypeVideo`                                                                                                                           | `kind: "iframe"` (YouTube/Vimeo) or `kind: "video"` (mp4)        |                                                                              |
| `audio`                                                                                                                                  | `kind: "audio"` (separate from allTypeVideo which is video-only) |                                                                              |
| `cite`                                                                                                                                   | `<blockquote>` text iDevice                                      | from `citeHtml` + `authorHtml`                                               |
| `headerIcon`                                                                                                                             | inline-styled banner text iDevice                                | icon + title + subtitle                                                      |
| `instruction`                                                                                                                            | small `<em>` paragraph                                           | preserves the UI hint                                                        |
| `launcher`                                                                                                                               | image + "elemento interactivo en el original" caption            |                                                                              |
| `pdfLink`                                                                                                                                | `<a target="_blank">` paragraph                                  |                                                                              |
| `hr`                                                                                                                                     | literal `<hr>`                                                   |                                                                              |
| `accordion`, `tabs`                                                                                                                      | `<details><summary>` per item                                    | wrapped in `<div class="adc-accordion">`                                     |
| `panel`                                                                                                                                  | `<aside>` with title + body                                      | inline-styled border                                                         |
| `popupSingle`, `popupBlock`                                                                                                              | `<details>` with "Ver más" summary                               |                                                                              |
| `table`                                                                                                                                  | flat HTML table                                                  | fallback path in `adaptContainerAsText`                                      |
| `teacherContent`                                                                                                                         | `kind: "container"` with `teacherOnly: true`                     | merged into next public block (see "Teacher mode" below)                     |
| `quiz`                                                                                                                                   | dispatches each child activity                                   | (see "Activities table" below)                                               |
| `blocks`, `row`, `column`, `columnActivity`, `pageBlock`, `activityNoInteractive`, `hiddenBlock`, `qWording`, `footerPage*`, `notesPage` | `kind: "container"` (recurse)                                    | go through the post-process pipeline                                         |
| `interface`                                                                                                                              | container (chrome we don't render)                               | logo, colours, glossary buttons — children still traversed for embedded text |

## ADC activities → eXe iDevices

ADC's `quiz` component holds one or more `q*Activity` children. Mappings:

| ADC activity                                           | eXe iDevice                                                                                    | Adapter                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `quizActivity` (with `quizOption.correct`)             | `form` (selection)                                                                             | `adaptMultiChoiceActivity`                                               |
| `qTrueFalseActivity` (with `qTrueFalseOption.correct`) | `trueorfalse` per statement                                                                    | `adaptTrueFalseActivity`                                                 |
| `qTapTapActivity` (matching origin→target)             | `flipcards` (front=origin, back=target)                                                        | `adaptTapTapActivity`                                                    |
| `qComboActivity` (dropdown rows)                       | one `form` (selection) question per row                                                        | `adaptComboActivity` — pairs `qWording.text[i+1]` with `qComboOption[i]` |
| `qFillInActivity`                                      | `form` (fill) with `*answer*` markers                                                          | `adaptFillInActivity`                                                    |
| `qDragAndDropActivity`                                 | text iDevice with ordered list of items                                                        | `adaptDragAndDropActivity`                                               |
| `qListeningActivity`                                   | text iDevice with image + SVG hotspot overlay (green=correct, red=decoy) + audio player if any | `adaptListeningActivity`                                                 |
| `qLikertActivity`                                      | text iDevice with table (☐ per scale option)                                                   | `adaptLikertActivity`                                                    |
| `qEssayActivity`, `qDrawActivity`, `qSpeakingActivity` | native `casestudy` iDevice (`history` = wording, `activities` = explanatory note)              | the three `adapt*` functions all return `questionType: "casestudy"`      |

## Teacher mode (`teacherContent`)

ADC's `teacherContent` is exactly equivalent to eXe's `teacherOnly`
property on a block/iDevice (see
`exelearning/src/shared/export/renderers/IdeviceRenderer.ts` and
`doc/elpx-format/pages-blocks.md`). The runtime adds the CSS class
`teacher-only` which is hidden unless the learner toggles teacher mode
on (`localStorage.exeTeacherMode = '1'`).

Two emission strategies, picked automatically:

1. **Standalone teacher block** — when a `teacherContent` has no
   public sibling immediately after. Emit one dedicated block with
   `block.teacherOnly = true`. All iDevices inside inherit the flag via
   the block-level CSS class.
2. **Merged into next public block** — when `teacherContent` is followed
   by a non-teacher sibling, `mergeTeacherIntoNext` (in
   `normalize-adc.ts`) wraps `[teacher*, next-public]` in a container
   with `metadata.groupAsBlock: true`. `convert.ts` `case "container"`
   opens one shared block; teacher children's iDevices get `teacherOnly:
true` _at the iDevice level_ (not block level), so the same block can
   mix teacher notes and public content. The `<blockName>` comes from
   the first public iDevice's title (see `blockNameFor` in
   `content-xml.ts`) — never from a teacher iDevice.

## Post-process pipeline (the heart of fidelity)

After visiting all children, every `adaptContainer` / `adaptPageContent`
runs the children through this chain:

```
flattenSingleChildContainers
  → absorbHeadings
    → groupMediaClusters
      → mergeTeacherIntoNext
```

- **flatten** unwraps `row > column > text` chains so a single-child
  container disappears and the leaf becomes a direct sibling. Without
  this, the heuristics below would never see headings buried in nested
  wrappers (`teacherContent` is _preserved_ so its flag stays).
- **absorbHeadings**: a text node whose `html` is just `<h1>…<h6>` is
  promoted to the next sibling's `title` (= eXe block name) and the
  standalone iDevice is dropped. Headings **always overwrite** any title
  the next sibling already had (image alt, auto-derived label) because
  the author's `<h3>` is more specific than `alt="Lectura"`.
- **groupMediaClusters**: a `[text?, media, text?]` run inside a
  container collapses into one rich text iDevice with `<figure>` +
  `<figcaption>` (the caption is the trailing text). Preserves the
  media's `title` onto the merged cluster so the block name survives.
- **mergeTeacherIntoNext**: see "Teacher mode" above.

## Block name suppression

Default placeholder titles ("Texto", "Form", "Image", "Video Title",
"True or false", "Caso práctico", …) emit an empty `<blockName>`.
`pickBlockName` + `blockNameFor` in `content-xml.ts` filter them out,
and `blockNameFor` prefers the first **public** iDevice's title over a
teacher one. ADC's placeholder titles ("Panel title", "Accordion
title", "Tab title", "Page Title", "Title PDFLink", …) are stripped
upstream by `meaningfulTitle()` in `normalize-adc.ts`.

## Sanitisation quirks worth remembering

- ADC's JSON double-escapes `</tag>` as `<\/tag>` (backslash + slash).
  `cleanProps()` in `read-adc-json.ts` strips the backslash from every
  string property before downstream code sees it — otherwise the
  heading regex misses and the HTML renders literal `<\/h3>`.
- The cover's body HTML often carries `color:#fff*` from the dark
  overlay it sat on in ADC. `stripLightTextColors` (in `normalize-adc.ts`)
  removes those declarations so the text isn't white-on-white when
  promoted to a light eXe page.
- `(copy)` / `(copy 2)` / `(copia)` suffixes from the authoring tool's
  duplicate feature are stripped by `sanitizeProjectTitle()` in
  `read-adc-json.ts`. Used by both readers.
- Project root: `promoteAdcCover` in `convert.ts` runs only when
  `resolved.kind === "adc"`. It promotes the cover page into the host
  page (so the first emitted page IS the root, not nested under an
  empty wrapper named after the package), then flattens the remaining
  content pages as top-level siblings (no nesting).

## URL handling

ADC components reference assets as `resources/imagenes/foo.png`. The
asset planner (`adc/asset-plan.ts`) builds three lookup keys per asset
(`resources/<rel>`, `/resources/<rel>`, bare `<rel>`, lowercased
variant) so any of those forms in source HTML maps to
`{{context_path}}/content/resources/<rel>` at convert time. `rewriteUrls`
(`utils/html.ts`) handles both `src="…"` / `href="…"` and CSS
`url(…)` in inline `style` attributes, so background images on the
cover survive the round trip. Question prompts go through the same
rewriter (`case "question"` in `convert.ts`).

## Fixtures and the unsupported sweep

`fixtures/adc/` has seven trimmed bundles covering all five flavours
plus native; `packages/core/tests/adc-fixtures.test.ts` parametrises
them. The acceptance bar is: every fixture must convert with
`unsupported: {}` (zero unmapped types). External user-supplied
bundles tested against the same bar:

- `LCL1ESO_SA0[1-9]_SCORM.zip` — 9 bundles
- `VAO1ESO_SA0[1-6]_SCORM.zip` — 6 bundles

They are not in the repo; ask the maintainer for them.

If a new ADC bundle surfaces an unmapped component, the workflow is:

1. Add the bundle (trimmed if large — drop the `573_*` runtime and any
   `resources/*` over a few hundred KB) to a temp folder.
2. Run `bun run packages/cli/src/index.ts convert <bundle> --report
/tmp/r.json -o /tmp/x.elpx` and inspect
   `r.activities[0].unsupportedItems` for new sourceType names.
3. For each, dump one example of that component (its properties +
   parent) from `project.json`, then add a `case "<name>":` branch in
   `dispatch()` returning an appropriate `NormalizedNode`.
