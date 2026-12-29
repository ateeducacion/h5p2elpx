import { strToU8, zipSync } from "fflate";

export type H5pFixtureInput = {
  title?: string;
  language?: string;
  mainLibrary: string;
  preloadedDependencies?: Array<{
    machineName: string;
    majorVersion: number;
    minorVersion: number;
  }>;
  content: unknown;
  /** path → bytes (under content/, e.g. `content/images/photo.png`) */
  extras?: Record<string, Uint8Array>;
};

export async function makeH5pZip(input: H5pFixtureInput): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {
    "h5p.json": strToU8(
      JSON.stringify({
        title: input.title ?? "Test",
        language: input.language ?? "en",
        mainLibrary: input.mainLibrary,
        preloadedDependencies: input.preloadedDependencies ?? [
          { machineName: input.mainLibrary, majorVersion: 1, minorVersion: 0 }
        ],
        embedTypes: ["div"]
      })
    ),
    "content/content.json": strToU8(JSON.stringify(input.content)),
    ...input.extras
  };
  return zipSync(files);
}
