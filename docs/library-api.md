# Library API — `h5p2elpx`

Browser-safe conversion library for embedding H5P import into eXeLearning
(or any host that can supply bytes and consume a ZIP).

## Install

```bash
npm install h5p2elpx
```

The package exports compiled ESM under `dist/` with TypeScript declarations, and
has the `h5p2elpx` command (see the README).
Production `exports` never point at TypeScript source.

### Publishing (maintainers)

`packages/core` is the only workspace that is published: its build adds the CLI
of `packages/cli`. `.github/workflows/release.yml` publishes it on npm when a
GitHub Release is published, with the release tag as its version. It runs only if
the repository variable `NPM_PUBLISH` is `true`, and uses npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers/), so there is no
token to store. That needs, once:

1. A first version published by hand by a maintainer, as npm only accepts a
   trusted publisher for a package that exists.
2. `NPM_PUBLISH` set to `true` in the variables of the repository.
3. In the settings of the package on npmjs.com, a GitHub Actions trusted publisher
   for `ateeducacion/h5p2elpx` and `release.yml`. Under "Allowed actions", choose
   `npm publish` too: a new configuration allows `npm stage publish`, and a direct
   `npm publish` only if it is chosen there.
4. A release within 2 days of creating that configuration, as it must complete its
   first successful publish in that time or it expires.

An existing configuration cannot be changed: to correct it, or once it has
expired, delete it and create it again.

Trusted publishing needs npm 11.5.1 and Node 22.14.0, or newer; the workflow uses
npm 11 and Node 24. Its `--provenance` is no longer needed with trusted publishing,
and harmless.

The workflow can also be run by hand
(`gh workflow run release.yml -f version=0.1.0`), but that is untested with the
trusted publisher.

## Public surface

### High-level: `importH5pAsElpx`

```ts
import {
  importH5pAsElpx,
  H5pImportError,
  H5P_IMPORT_DEFAULTS,
  type H5pImportOptions,
  type H5pImportResult,
  type H5pImportErrorCode
} from "h5p2elpx";

function importH5pAsElpx(
  data: Uint8Array | ArrayBuffer,
  options: H5pImportOptions
): Promise<H5pImportResult>;
```

```ts
type H5pImportOptions = {
  filename: string; // required — used in reports and original embedding
  title?: string;
  language?: string;
  layout?: "blocks" | "pages" | "preserve";
  unsupported?: "keep" | "text" | "drop";
  includeOriginalH5p?: boolean;
  strict?: boolean;
  enableSearch?: boolean;
  enableMathJax?: boolean;
  theme?: string;
  templateElpx: Uint8Array | ArrayBuffer; // required
};

type H5pImportResult = {
  elpx: Uint8Array;
  project: ElpxProject;
  report: ConversionReport;
};
```

Defaults (`H5P_IMPORT_DEFAULTS`) — **only** for this wrapper:

| Field                | Value        |
| -------------------- | ------------ |
| `layout`             | `"preserve"` |
| `unsupported`        | `"keep"`     |
| `includeOriginalH5p` | `true`       |
| `strict`             | `false`      |
| `enableSearch`       | `false`      |
| `enableMathJax`      | `false`      |

These do **not** change `DEFAULT_OPTIONS` used by `convert()` / CLI / web.

### Lower-level: project stage

```ts
function convertToElpxProject(
  inputs: ConvertInput[],
  options?: Partial<ConversionOptions>
): Promise<ConvertToProjectResult>;

// Alias kept for issue #34 naming (same implementation; accepts H5P and ADC).
const convertH5pToElpxProject = convertToElpxProject;
```

`ConvertToProjectResult` contains `project`, `report`, optional
`originalH5pPackages`, and the resolved `options`. No ZIP is written.

### Compatibility: `convert`

```ts
function convert(
  inputs: ConvertInput[],
  options?: Partial<ConversionOptions>
): Promise<ConvertResult>; // { elpx, project, report }
```

Implemented as `convertToElpxProject` + `writeElpx`. Template bytes remain
optional here (bare ZIP fallback) for CLI/legacy callers.

### Writer

```ts
function writeElpx(
  project: ElpxProject,
  options?: {
    templateBytes?: Uint8Array;
    originalH5pPackages?: Array<{ name: string; data: Uint8Array }>;
    theme?: string;
    enableSearch?: boolean;
    enableMathJax?: boolean;
  }
): Promise<Uint8Array>;
```

## Template strategy

**Approach A — host-provided template.**

`importH5pAsElpx` requires `templateElpx`. eXeLearning should pass a template
built for the same static runtime it ships (same major/minor as its
`exelearning-static` bundle). Mismatched templates may open but can break
idevice runtimes or themes.

How to obtain a template in this monorepo:

```bash
make template   # downloads upstream static zip → fixtures/elpx/template.elpx
```

The web app loads `template.elpx` from its static assets at runtime — hosts
should do the same with their own versioned asset.

## Errors

`H5pImportError` carries:

| Code                  | Meaning                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `INVALID_H5P`         | Not a readable H5P package (bad ZIP, missing `h5p.json` / `content.json`, …) |
| `INVALID_OPTIONS`     | Missing/empty `filename`, etc.                                               |
| `TEMPLATE_REQUIRED`   | Missing or empty `templateElpx`                                              |
| `INVALID_TEMPLATE`    | Template bytes are not a usable `.elpx` ZIP                                  |
| `UNSUPPORTED_CONTENT` | Strict mode hit unsupported/partial content                                  |
| `ELPX_WRITE_FAILED`   | ZIP generation failed for other reasons                                      |
| `CONVERSION_FAILED`   | Unexpected conversion failure                                                |

Partial conversion in non-strict mode does **not** throw; inspect
`result.report.summary` and `activities[].unsupportedItems`.

## Browser example (downloadable Blob)

```ts
const templateElpx = new Uint8Array(
  await fetch(`${baseUrl}/template.elpx`).then((r) => r.arrayBuffer())
);

const file = /* File from <input type="file" accept=".h5p"> */;
const { elpx, report } = await importH5pAsElpx(await file.arrayBuffer(), {
  filename: file.name,
  templateElpx
});

const url = URL.createObjectURL(new Blob([elpx], { type: "application/zip" }));
const a = document.createElement("a");
a.href = url;
a.download = file.name.replace(/\.h5p$/i, ".elpx");
a.click();
URL.revokeObjectURL(url);
```

## Architecture

```text
H5P/ADC bytes
  → read / normalize
  → convertToElpxProject  → ElpxProject + ConversionReport
  → writeElpx             → .elpx Uint8Array
```

`importH5pAsElpx` is a thin H5P-only facade over that pipeline with
eXe-oriented defaults and mandatory template bytes.

## Memory and security

- Entire conversion is in-memory via fflate, and synchronous while it zips or
  unzips. Peak memory scales with package size.
- Core never writes user-controlled paths to disk.
- Hosts should treat untrusted `.h5p` uploads carefully (size limits, timeouts).
- Filenames from the host are used in reports and as archive entry names under
  `content/resources/original/`; prefer basename-only values.

## Compatibility

| Consumer                            | API                                                     |
| ----------------------------------- | ------------------------------------------------------- |
| eXeLearning H5P import              | `importH5pAsElpx`                                       |
| Web app (H5P + ADC)                 | `convert` with `templateBytes`                          |
| CLI                                 | `convert` after reading files and optional `--template` |
| Direct project integration (future) | `convertToElpxProject` → Yjs                            |

## Package build

```bash
bun run --cwd packages/core build
# or: make core-build
```

Emits `packages/core/dist/**/*.js` + `.d.ts` with rewritten import extensions
for Node/bundler resolution outside this monorepo, and the CLI as `dist/cli.js`.
