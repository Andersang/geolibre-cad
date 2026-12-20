/**
 * Builders of small ASCII DXF texts for import tests.
 * @packageDocumentation
 */

/** A DXF group: code and value. */
export type Group = readonly [number, string | number];

/**
 * Writes groups as DXF text lines.
 * @param groups - The groups.
 * @returns The text, one code line and one value line per group.
 */
export function groupsToText(groups: readonly Group[]): string {
  let out = "";
  for (const [code, value] of groups) out += `${String(code)}\n${String(value)}\n`;
  return out;
}

/**
 * Builds a minimal DXF with a HEADER (when `insunits` is given) and an ENTITIES section.
 * @param entities - The entity groups, each entity starting with its `0` group.
 * @param insunits - The `$INSUNITS` value, or `null` to leave the header out.
 * @returns The DXF text.
 */
export function minimalDxf(entities: readonly Group[], insunits: number | null = null): string {
  const header: Group[] =
    insunits === null
      ? []
      : [
          [0, "SECTION"],
          [2, "HEADER"],
          [9, "$INSUNITS"],
          [70, insunits],
          [0, "ENDSEC"],
        ];
  return groupsToText([
    ...header,
    [0, "SECTION"],
    [2, "ENTITIES"],
    ...entities,
    [0, "ENDSEC"],
    [0, "EOF"],
  ]);
}

/**
 * The groups of a LINE.
 * @param a - The start point.
 * @param b - The end point.
 * @param layer - The layer name.
 * @returns The groups.
 */
export function lineGroups(
  a: readonly [number, number],
  b: readonly [number, number],
  layer = "0",
): Group[] {
  return [
    [0, "LINE"],
    [8, layer],
    [10, a[0]],
    [20, a[1]],
    [30, 0],
    [11, b[0]],
    [21, b[1]],
    [31, 0],
  ];
}
