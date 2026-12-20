/**
 * Saves plugin output through the host's file dialog, or a browser download when the host has none.
 * @packageDocumentation
 */

import type { HostApp, HostFileDialogOptions } from "./app-types";

/** MIME type and dialog filter for each extension the plugin saves. */
const FILE_KINDS: Readonly<Record<string, { mime: string; filter: string }>> = {
  zip: { mime: "application/zip", filter: "Zip archive" },
  json: { mime: "application/json", filter: "JSON" },
};

/** The extension of a file name, lower case, without the dot. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Saves bytes under a file name. Uses the host's `saveBinaryFile` when present; otherwise clicks a
 * temporary `<a download>` link to an object URL, revoked on the next task after the click.
 *
 * @param app - The host API.
 * @param name - The suggested file name.
 * @param bytes - The file contents.
 * @returns `false` when the user cancelled the host's save dialog, otherwise `true`.
 * @throws Error when the host fails to write the file.
 */
export async function saveFile(app: HostApp, name: string, bytes: Uint8Array): Promise<boolean> {
  const extension = extensionOf(name);
  const kind = FILE_KINDS[extension];
  const options: HostFileDialogOptions = kind
    ? { description: kind.filter, extensions: [extension], mimeType: kind.mime, promptName: true }
    : extension
      ? { extensions: [extension], promptName: true }
      : { promptName: true };
  const saved = await app.saveBinaryFile?.(name, bytes, options);
  if (saved !== undefined) return saved !== null;
  const blob = new Blob([new Uint8Array(bytes)], {
    type: kind?.mime ?? "application/octet-stream",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = "none";
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    // Revoke on the next task so the browser has started the download.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
  return true;
}
