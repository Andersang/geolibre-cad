import { describe, expect, it } from "vitest";
import { decodeText, mtextPlain } from "../../../src/core/import/text-codes";

describe("decodeText", () => {
  it("decodes %% control codes and unicode escapes", () => {
    expect(decodeText("N 45%%d30'15\"E")).toBe("N 45°30'15\"E");
    expect(decodeText("%%c12 %%P0.5 100%%% %%uunder%%u %%oover%%o %%065 \\U+00b0")).toBe(
      "Ø12 ±0.5 100% under over A °",
    );
  });
});

describe("mtextPlain", () => {
  it("strips formatting and decodes %% codes", () => {
    expect(mtextPlain("{\\H2.5;\\C1;Lot}\\P12\\~A\\\\B \\U+00B0\\fArial|b1;x %%d")).toBe(
      "Lot\n12 A\\B °x °",
    );
    expect(mtextPlain("\\S1^2;")).toBe("1/2");
  });
});
