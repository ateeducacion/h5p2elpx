import { readZip, type Zip } from "../utils/zip.ts";

/**
 * Load a minimal `.elpx` template provided by the user (or fall back to an
 * empty template when none is supplied). Returns the entries, which the
 * writer can change freely.
 */
export function loadTemplate(templateBytes?: Uint8Array): Zip {
  if (templateBytes && templateBytes.byteLength > 0) {
    return readZip(templateBytes);
  }
  return new Map();
}
