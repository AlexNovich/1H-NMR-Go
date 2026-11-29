// Supplied by the build from the exact bundled font's cmap.
declare const PRINT_GLYPHS: number[];
const glyphs = new Set(PRINT_GLYPHS);

export function printableText(value: string): boolean {
  return Array.from(value).every(character =>
    character === "\n" || glyphs.has(character.codePointAt(0)!));
}
