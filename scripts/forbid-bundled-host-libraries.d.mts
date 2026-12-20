import type { Plugin } from "vite";

/** Import specifiers (packages or `scope/` prefixes) the host already provides. */
export declare const HOST_PROVIDED_PACKAGES: readonly string[];

/**
 * Whether an import specifier names a host-provided package (or a subpath of one).
 *
 * @param id - The import specifier.
 * @param packages - The packages to match.
 * @returns The matched package entry, or null.
 */
export declare function hostProvidedPackage(
  id: string,
  packages?: readonly string[],
): string | null;

/**
 * A Vite plugin that fails the build on a value import of a host-provided package.
 *
 * @param options - Optional override of the package list.
 * @returns The Vite plugin.
 */
export declare function forbidBundledHostLibraries(options?: {
  packages?: readonly string[];
}): Plugin;
