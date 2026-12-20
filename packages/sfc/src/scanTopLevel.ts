/**
 * @file scanTopLevel.ts
 * @description
 * Scans tokenized script to find top‑level declarations:
 * - const / let / var
 * - function declarations
 * - class declarations
 *
 * This is a shallow, top‑level‑only scanner. It does not descend into
 * nested blocks or expressions.
 */

import { visitPatternBindings } from "./compileScriptReferences.js";
import type { Token } from "./tokenizeScript.js";

export interface TopLevelScanResult {
  identifiers: string[];
}

/**
 * Scans tokens for top‑level declarations and collects identifier names.
 *
 * @param tokens - Token stream from `tokenizeScript`.
 * @returns A list of top‑level identifiers.
 */
export function scanTopLevel(tokens: Token[], declarations?: Map<string, number>): TopLevelScanResult {
  const identifiers: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.value === "{") depth++;
    if (tok.value === "}") depth = Math.max(0, depth - 1);

    if (depth !== 0 || tok.type !== "keyword" || tok.value === "export" || tok.value === "import") continue;
    // Function expressions name themselves only inside their own body.
    if (tok.value === "function") {
      const before = tokens[i - 1]?.value === "async" ? tokens[i - 2] : tokens[i - 1];
      if (before && ["=", "(", ",", ":", "=>"].includes(before.value)) continue;
    }
    const name = tokens[i + 1];
    if (name?.type === "identifier") {
      identifiers.push(name.value);
      declarations?.set(name.value, i);
    } else if (declarations && (name?.value === "{" || name?.value === "[")) {
      visitPatternBindings(tokens, i + 1, binding => declarations.set(binding, i));
    }
  }

  return { identifiers };
}
