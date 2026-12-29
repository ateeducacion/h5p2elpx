import { inflateSync, strToU8, zipSync, type Zippable } from "fflate";

/** A file of a ZIP, inflated when it is read. One read from an archive has its date and DOS attributes. */
export type ZipEntry = { bytes(): Uint8Array; text(): string; mtime?: Date; attrs?: number };
/** Entries by path, in the archive's order. A path that ends in "/" is a folder. */
export type Zip = Map<string, ZipEntry>;
/** An entry as the archive lists it. `path` has "." and ".." resolved; `storedName` is as written. */
export type StoredEntry = ZipEntry & { path: string; storedName: string; crc: number };

const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(data: Uint8Array): number {
  let crc = -1;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

const entryOf = (bytes: () => Uint8Array): ZipEntry => ({
  bytes,
  text: () => utf8.decode(bytes())
});

/** "a/./b/../c" → "a/c"; ".." never climbs above the root. */
function resolvePath(path: string): string {
  const out: string[] = [];
  path.split("/").forEach((part, i, all) => {
    if (part === "..") out.pop();
    else if (part !== "." && (part !== "" || i === 0 || i === all.length - 1)) out.push(part);
  });
  return out.join("/");
}

/**
 * Every entry of a ZIP, from its central directory; nothing is inflated until it is read. fflate's
 * own unzipSync reads names without the UTF-8 flag as Latin-1, hides entries with a repeated name and
 * ignores encryption and CRC-32, so only its inflater is used here.
 */
export function listZip(data: Uint8Array): StoredEntry[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const within = (at: number, length: number): number => {
    if (at + length > data.length) throw new Error("Corrupted zip: unexpected end of data");
    return at;
  };
  const u16 = (at: number): number => view.getUint16(within(at, 2), true);
  const u32 = (at: number): number => view.getUint32(within(at, 4), true);
  const findLast = (signature: number, from: number): number => {
    let at = from;
    while (at >= 0 && u32(at) !== signature) at--;
    if (at < 0)
      throw new Error("Corrupted zip: can't find end of central directory. Is this a ZIP file?");
    return at;
  };

  let end = findLast(0x06054b50, data.length - 22);
  let [count, size, offset] = [u16(end + 10), u32(end + 12), u32(end + 16)];
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    end = findLast(0x06064b50, end); // ZIP64
    [count, size, offset] = [u32(end + 32), u32(end + 40), u32(end + 48)];
  }
  // Offsets do not count what was put before the archive (a self-extracting one).
  const start = end - size - offset;
  if (start < 0) throw new Error(`Corrupted zip: missing ${-start} bytes`);

  const entries: StoredEntry[] = [];
  let p = start + offset;
  while (p + 46 <= data.length && u32(p) === 0x02014b50) {
    const flags = u16(p + 8);
    const method = u16(p + 10);
    let [packed, full, local] = [u32(p + 20), u32(p + 24), u32(p + 42)];
    if (flags & 1) throw new Error("Encrypted zip are not supported");
    if (method !== 0 && method !== 8) throw new Error(`Corrupted zip: unknown method ${method}`);

    const extra = p + 46 + u16(p + 28);
    const extraEnd = extra + u16(p + 30);
    let unicodeName = -1;
    for (let x = extra; x + 4 < extraEnd; x += 4 + u16(x + 2)) {
      if (u16(x) === 0x7075 && !(flags & 0x800) && data[x + 4] === 1) unicodeName = x;
      if (u16(x) !== 1) continue;
      let at = x + 4; // ZIP64: only the values that did not fit, in this order
      const wide = (value: number): number => (value === 0xffffffff ? u32((at += 8) - 8) : value);
      [full, packed, local] = [wide(full), wide(packed), wide(local)];
    }

    local += start;
    if (u32(local) !== 0x04034b50) throw new Error("Corrupted zip: local header not found");
    // Some Windows zippers write "\" in the directory and "/" here, so the path is the local name.
    const localName = data.subarray(local + 30, local + 30 + u16(local + 26));
    const from = local + 30 + localName.length + u16(local + 28);
    const content = data.subarray(within(from, packed), from + packed);
    let name = utf8.decode(localName);
    if (unicodeName >= 0 && u32(unicodeName + 5) === crc32(localName)) {
      const x = unicodeName;
      name = utf8.decode(data.subarray(x + 9, x + 4 + u16(x + 2)));
    }
    const path = resolvePath(name);
    const folder = (u32(p + 38) & 0x10) !== 0 && !path.endsWith("/");

    const bytes = (): Uint8Array => {
      let out: Uint8Array | undefined;
      try {
        // Room for one byte more than declared shows a false size; DEFLATE never expands more than 1032:1.
        out = method
          ? inflateSync(content, {
              out: new Uint8Array(Math.min(full, content.length * 1032) + 1)
            })
          : content.slice();
      } catch {
        // Reported below: damaged data never has the declared size.
      }
      if (out?.length !== full) throw new Error("Uncompressed data size mismatch");
      return out;
    };
    const [time, date] = [u16(p + 12), u16(p + 14)];
    entries.push({
      ...entryOf(bytes),
      // Local time, in steps of two seconds.
      mtime: new Date(
        (date >> 9) + 1980,
        ((date >> 5) & 15) - 1,
        date & 31,
        time >> 11,
        (time >> 5) & 63,
        (time & 31) * 2
      ),
      attrs: u32(p + 38) & 0x3f,
      path: folder ? `${path}/` : path,
      storedName: utf8.decode(data.subarray(p + 46, extra)),
      crc: u32(p + 16)
    });
    p = extraEnd + u16(p + 32);
  }
  if (count > 0 && entries.length === 0) throw new Error("Corrupted zip: no central directory");
  return entries;
}

/** The files of a ZIP by path; of two entries with the same path, the last one counts. */
export function readZip(data: Uint8Array): Zip {
  return new Map(listZip(data).map((entry) => [entry.path, entry]));
}

/** Adds or replaces a file, adding before it the folders it is in. */
export function addFile(zip: Zip, path: string, data: Uint8Array | string): void {
  for (let i = path.indexOf("/", 1); i > 0; i = path.indexOf("/", i + 1)) {
    const folder = path.slice(0, i + 1);
    if (!zip.has(folder))
      zip.set(
        folder,
        entryOf(() => new Uint8Array())
      );
  }
  const bytes = typeof data === "string" ? strToU8(data) : data;
  zip.set(
    path,
    entryOf(() => bytes)
  );
}

export function writeZip(zip: Zip): Uint8Array {
  // No prototype: a file may be named "__proto__".
  const files: Zippable = Object.create(null);
  for (const [path, entry] of zip) {
    const data = entry.bytes();
    // fflate writes the years 1980 to 2099: an entry with another, or with none, gets the time of writing.
    const year = entry.mtime?.getFullYear() ?? 0;
    files[path] = [
      data,
      {
        level: data.length > 0 ? 6 : 0,
        attrs: (entry.attrs ?? 0) | (path.endsWith("/") ? 0x10 : 0),
        ...(year >= 1980 && year <= 2099 ? { mtime: entry.mtime } : {})
      }
    ];
  }
  return zipSync(files);
}
