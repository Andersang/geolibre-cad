import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const bundleDir = join(rootDir, "geolibre-plugin");
const manifestPath = join(bundleDir, "plugin.json");
const CRC_TABLE = createCrcTable();
// 1980-01-01 00:00, the earliest zip date, written as DOS date/time fields
// directly so the result doesn't depend on the machine's time zone.
const FIXED_DOS_DATE_TIME = { date: (1 << 5) | 1, time: 0 };
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const outputPath = join(bundleDir, `${manifest.id}-${manifest.version}.zip`);

const entries = [
  ["plugin.json", manifestPath],
  [manifest.entry, join(bundleDir, manifest.entry)],
];

if (manifest.style) {
  entries.push([manifest.style, join(bundleDir, manifest.style)]);
}

// The AGPL text and the notices of every bundled library travel with the zip:
// both licences require the notices to accompany each copy.
const thirdPartyPath = join(bundleDir, "THIRD_PARTY_LICENSES.txt");
await mkdir(bundleDir, { recursive: true });
await writeFile(thirdPartyPath, await thirdPartyNotices());
entries.push(["LICENSE", join(rootDir, "LICENSE")]);
entries.push(["THIRD_PARTY_LICENSES.txt", thirdPartyPath]);

const zip = await createZip(entries);
await writeFile(outputPath, zip);
console.log(`Created ${outputPath}`);
// The GeoLibre plugin registry pins a release zip by this hash (source.sha256).
console.log(`SHA-256 ${createHash("sha256").update(zip).digest("hex")}`);

/**
 * Build the notices file for every production dependency bundled into the plugin.
 *
 * @returns The concatenated licence texts, sorted by package name.
 */
async function thirdPartyNotices() {
  const rootPackage = JSON.parse(await readFile(join(rootDir, "package.json"), "utf8"));
  const seen = new Map();
  const pending = Object.keys(rootPackage.dependencies ?? {});
  while (pending.length > 0) {
    const name = pending.pop();
    if (seen.has(name)) {
      continue;
    }
    const packageDir = join(rootDir, "node_modules", name);
    const pkg = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
    seen.set(name, { pkg, packageDir });
    pending.push(...Object.keys(pkg.dependencies ?? {}));
  }
  const sections = [];
  for (const name of [...seen.keys()].sort()) {
    const { pkg, packageDir } = seen.get(name);
    const licenceFile = (await readdir(packageDir)).find((file) =>
      /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(file),
    );
    const author = typeof pkg.author === "string" ? pkg.author : pkg.author?.name;
    const text = licenceFile
      ? (await readFile(join(packageDir, licenceFile), "utf8")).trim()
      : `${pkg.license} licence. Copyright (c) ${author ?? "the " + name + " authors"}.\n` +
        "No licence file ships with this package; see https://spdx.org/licenses/" +
        `${pkg.license}.html for the full terms.`;
    sections.push(`${name} ${pkg.version} (${pkg.license})\n${"=".repeat(60)}\n${text}\n`);
  }
  return `Third-party software bundled in this plugin\n\n${sections.join("\n")}`;
}

async function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, path] of entries) {
    const data = await readFile(path);
    const encodedName = Buffer.from(name, "utf8");
    const crc = crc32(data);
    // A fixed timestamp keeps the zip reproducible: rebuilding the same files
    // gives the same bytes, and so the same SHA-256 for the plugin registry.
    const { date, time } = FIXED_DOS_DATE_TIME;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(encodedName.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, encodedName, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(encodedName.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, encodedName);
    offset += localHeader.length + encodedName.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createCrcTable() {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}
