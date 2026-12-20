/**
 * @file tokenizeScript.ts
 * @description
 * Tiny tokenizer for Terajs script analysis.
 *
 * We only care about:
 * - identifiers
 * - keywords (import, const, let, var, function, class)
 * - basic punctuation
 *
 * We explicitly do NOT fully parse JS. This is a lightweight tokenizer
 * to support top‑level scanning.
 */

import { isIdentifierChar, isIdentifierStart, skipLiteralOrComment } from "./compileScriptLexing.js";

export type TokenType =
  | "identifier"
  | "keyword"
  | "string"
  | "punct"
  | "eof";

export interface Token {
  type: TokenType;
  value: string;
  /** Exclusive end offset in the original script. */
  index: number;
}

/**
 * Keywords we care about for top‑level analysis.
 */
const KEYWORDS = new Set([
  "import",
  "const",
  "let",
  "var",
  "function",
  "class",
  "export"
]);

/**
 * Tokenizes a script into a flat list of tokens.
 *
 * @param source - JS/TS source code.
 * @returns An array of tokens.
 */
export function tokenizeScript(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    const end = skipLiteralOrComment(source, i);
    if (end !== i) {
      if (ch !== "/" || (source[i + 1] !== "/" && source[i + 1] !== "*")) {
        tokens.push({ type: "string", value: source.slice(i, end), index: end });
      }
      i = end;
      continue;
    }

    if (isIdentifierStart(ch)) {
      const start = i++;
      while (i < length && isIdentifierChar(source[i])) i++;
      const value = source.slice(start, i);
      tokens.push({ type: KEYWORDS.has(value) ? "keyword" : "identifier", value, index: i });
      continue;
    }

    const value = ch === "=" && source[i + 1] === ">" ? "=>" : ch;
    i += value.length;
    tokens.push({ type: "punct", value, index: i });
  }

  tokens.push({ type: "eof", value: "", index: length });
  return tokens;
}
