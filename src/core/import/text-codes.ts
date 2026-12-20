/**
 * Decoding of DXF text: `\U+XXXX` escapes, `%%` control codes and MTEXT formatting.
 * @packageDocumentation
 */

/** `%%` control codes with a fixed meaning; `%%u` and `%%o` (underline, overline) drop out. */
const PERCENT_CODES: Readonly<Record<string, string>> = {
  d: "°",
  c: "Ø",
  p: "±",
  "%": "%",
  u: "",
  o: "",
};

/** MTEXT codes that take an argument ended by `;`. */
const MTEXT_ARG_CODES = "ACcFfHQTWp";

/** MTEXT codes that switch a property and take no argument. */
const MTEXT_TOGGLES = "LlOoKkNX";

/**
 * Decodes `%%` control codes: `%%d` °, `%%c` Ø, `%%p` ±, `%%%` %, `%%nnn` the character with
 * that decimal code; `%%u` and `%%o` are removed.
 * @param s - The text.
 * @returns The decoded text.
 */
function decodePercent(s: string): string {
  if (!s.includes("%%")) return s;
  return s.replace(/%%(\d{3}|[dcpuo%])/gi, (_m, code: string) =>
    code.length === 3
      ? String.fromCharCode(Number(code))
      : (PERCENT_CODES[code.toLowerCase()] ?? ""),
  );
}

/**
 * Decodes TEXT (and ATTRIB) content: `\U+XXXX` escapes and `%%` control codes.
 * @param s - The DXF text value.
 * @returns The plain text.
 */
export function decodeText(s: string): string {
  const unicode = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_m, hex: string) =>
    String.fromCodePoint(parseInt(hex, 16)),
  );
  return decodePercent(unicode);
}

/**
 * Removes MTEXT formatting: `\P` becomes a newline, `\~` a space, `\\`, `\{` and `\}` their
 * characters; `\U+XXXX` and `%%` codes are decoded; stacked fractions `\Sa^b;` become `a/b`;
 * font, height, colour and other codes and the grouping braces are dropped.
 * @param s - MTEXT content.
 * @returns The plain text.
 */
export function mtextPlain(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === "{" || ch === "}") continue;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const code = s.charAt(i + 1);
    if (code === "") break;
    i++;
    if (code === "P") out += "\n";
    else if (code === "~") out += " ";
    else if (code === "U" && /^\+[0-9A-Fa-f]{4}$/.test(s.slice(i + 1, i + 6))) {
      out += String.fromCodePoint(parseInt(s.slice(i + 2, i + 6), 16));
      i += 5;
    } else if (code === "S") {
      const end = s.indexOf(";", i + 1);
      const stack = s.slice(i + 1, end < 0 ? s.length : end);
      out += stack.replace(/[\^#/]/, "/");
      i = end < 0 ? s.length : end;
    } else if (MTEXT_ARG_CODES.includes(code)) {
      const end = s.indexOf(";", i + 1);
      if (end >= 0) i = end;
    } else if (!MTEXT_TOGGLES.includes(code)) {
      out += code;
    }
  }
  return decodePercent(out);
}
