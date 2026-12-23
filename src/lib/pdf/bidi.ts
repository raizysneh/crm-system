/**
 * Turns logical text (as typed) into the left-to-right visual order a PDF draws,
 * for a right-to-left (Hebrew) line. PDF has no bidi support of its own.
 *
 * - Hebrew and neutral characters read right to left (their order is reversed,
 *   and brackets are mirrored);
 * - runs of English letters and numbers, including "12:30", "2026-12",
 *   "3.5", "a@b.co", stay left to right as written.
 */

const LTR_CHAR = /[A-Za-z0-9\u00C0-\u024F]/;
// Characters that join an LTR run when they sit between two LTR characters.
const LTR_JOINER = /[.,:/\-@_+%&'#]/;
const MIRROR: Record<string, string> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<" };

export function toVisual(text: string): string {
  const chars = Array.from(text ?? "");
  // Mark which characters belong to an LTR run.
  const ltr = chars.map(c => LTR_CHAR.test(c));
  for (let i = 1; i < chars.length - 1; i++) {
    if (!ltr[i] && LTR_JOINER.test(chars[i]) && ltr[i - 1] && LTR_CHAR.test(chars[i + 1])) ltr[i] = true;
  }
  // Spaces between two English words stay inside the run ("Google Ads").
  for (let i = 1; i < chars.length - 1; i++) {
    if (chars[i] === " " && ltr[i - 1] && /[A-Za-z]/.test(chars[i - 1])) {
      let j = i; while (j < chars.length && chars[j] === " ") j++;
      if (j < chars.length && /[A-Za-z]/.test(chars[j])) for (let k = i; k < j; k++) ltr[k] = true;
    }
  }

  // Build runs, then lay them out right to left.
  const runs: { ltr: boolean; text: string[] }[] = [];
  chars.forEach((c, i) => {
    const last = runs[runs.length - 1];
    if (last && last.ltr === ltr[i]) last.text.push(c);
    else runs.push({ ltr: ltr[i], text: [c] });
  });
  return runs
    .reverse()
    .map(r => (r.ltr ? r.text.join("") : r.text.reverse().map(c => MIRROR[c] ?? c).join("")))
    .join("");
}

/** Splits logical text into lines that fit `maxWidth`, measured with `width()`. */
export function wrapLogical(text: string, maxWidth: number, width: (s: string) => number): string[] {
  const words = (text ?? "").split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? line + " " + w : w;
    if (width(next) <= maxWidth || !line) line = next;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
