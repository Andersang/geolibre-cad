import type { ImageFormat } from "../types";
import type { ImagePlan } from "./capture-plan";

/**
 * Returns the world file extension conventionally paired with an image format.
 *
 * @param format - The image format.
 * @returns `.pgw` for PNG, `.jgw` for JPEG, `.wpw` for WebP.
 */
export function worldFileExtension(format: ImageFormat): ".pgw" | ".jgw" | ".wpw" {
  return { png: ".pgw", jpeg: ".jgw", webp: ".wpw" }[format] as ".pgw" | ".jgw" | ".wpw";
}

/**
 * Builds the world file text for a plan: pixel size, two zero rotation terms, negative pixel size,
 * then the local coordinates of the top-left pixel centre, each with 10 decimals.
 *
 * @param plan - The image plan.
 * @returns Six lines with `\n` endings and a trailing newline.
 */
export function worldFileText(plan: ImagePlan): string {
  const { pixelSize, localOrigin, heightPx } = plan;
  const x = localOrigin[0] + pixelSize / 2;
  const y = localOrigin[1] + heightPx * pixelSize - pixelSize / 2;
  return [pixelSize, 0, 0, -pixelSize, x, y].map((v) => `${v.toFixed(10)}\n`).join("");
}
