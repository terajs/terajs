/**
 * @file stripTypes.ts
 * @description
 * Very small, dependency‑free TypeScript stripper for Terajs SFC `<script>` blocks.
 *
 * This is NOT a full TS parser. It focuses on:
 * - removing `: Type` annotations on variables, params, and properties
 * - removing `interface` and `type` declarations
 * - removing generic parameters on functions (`<T>`)
 *
 * The goal is to make the script valid JavaScript for further processing,
 * not to perfectly understand TypeScript semantics.
 */

import {
  findMatchingDelimiter,
  isIdentifierStart,
  skipBlockComment,
  skipLineComment,
  skipLiteralOrComment,
  skipStringLiteral as skipQuotedLiteral,
} from "./compileScriptLexing.js";

/**
 * Strips a subset of TypeScript syntax from a script string.
 *
 * @param source - Raw script content (TS or JS).
 * @returns A JS‑compatible string with TS syntax removed.
 */
export function stripTypes(source: string): string {
  let code = source;

  // Remove interface declarations
  code = code.replace(/interface\s+\w+\s*{[^}]*}/gms, "");

  // Remove type aliases
  code = code.replace(/type\s+\w+\s*=\s*[^;]+;/gms, "");

  // Remove simple generic parameters on functions: function foo<T>(...
  code = code.replace(/function\s+(\w+)\s*<[^>]+>\s*\(/g, "function $1(");

  // Remove simple generic arrow functions: const foo = <T>(...
  code = code.replace(/=\s*<[^>]+>\s*\(/g, "= (");

  // Remove type annotations without corrupting normal object literal values.
  code = stripTypeAnnotations(code);

  return code;
}

type SignificantToken = {
  type: "word" | "punct";
  value: string;
  index: number;
};

type Scope =
  | {
      kind: "paren";
      openIndex: number;
      prevToken: SignificantToken | null;
      prevPrevToken: SignificantToken | null;
    }
  | {
      kind: "brace";
      subtype: "block" | "class" | "object";
      openIndex: number;
    }
  | {
      kind: "bracket";
      openIndex: number;
    };

type DeclarationState = {
  depth: number;
  awaitingType: boolean;
};

const CONTROL_FLOW_KEYWORDS = new Set(["catch", "for", "if", "switch", "while", "with"]);

function stripTypeAnnotations(source: string): string {
  const lastColon = source.lastIndexOf(":");
  if (lastColon < 0) return source;

  const scopes: Scope[] = [];
  let closedParen: Extract<Scope, { kind: "paren" }> | null = null;
  let previousToken: SignificantToken | null = null;
  let lastToken: SignificantToken | null = null;
  let declaration: DeclarationState | null = null;
  let pendingClassBrace = false;
  let output = "";
  let segmentStart = 0;

  // Keep unmodified spans intact. Most JS colons are bindings or object
  // properties, so there is usually nothing to copy or rewrite.
  for (let index = 0; index <= lastColon;) {
    const char = source[index];
    const literalEnd = skipLiteralOrComment(source, index);
    if (literalEnd !== index) {
      index = literalEnd;
      continue;
    }
    if (isWhitespace(char)) {
      index++;
      continue;
    }

    if (isIdentifierStart(char)) {
      const end = readIdentifier(source, index);
      const word = source.slice(index, end);
      if (word === "class") pendingClassBrace = true;
      if (word === "const" || word === "let" || word === "var") {
        declaration = { depth: scopes.length, awaitingType: true };
      }
      previousToken = lastToken;
      lastToken = { type: "word", value: word, index };
      index = end;
      continue;
    }

    if (char === "(") {
      scopes.push({ kind: "paren", openIndex: index, prevToken: lastToken, prevPrevToken: previousToken });
    } else if (char === ")") {
      closedParen = popScope(scopes, "paren");
    } else if (char === "{") {
      scopes.push({ kind: "brace", subtype: classifyBraceScope(lastToken, pendingClassBrace), openIndex: index });
      pendingClassBrace = false;
    } else if (char === "}") {
      popScope(scopes, "brace");
    } else if (char === "[") {
      scopes.push({ kind: "bracket", openIndex: index });
    } else if (char === "]") {
      popScope(scopes, "bracket");
    } else if (char === ":" && shouldStripTypeAnnotation(source, scopes, closedParen, declaration, lastToken)) {
      const result = findTypeAnnotationEnd(source, index + 1, lastToken?.value === ")");
      output += source.slice(segmentStart, index);
      if (result.preserveSpace && output && !isWhitespace(output[output.length - 1])) output += " ";
      segmentStart = result.endIndex;
      index = segmentStart;
      continue;
    } else if (declaration && scopes.length === declaration.depth) {
      if (char === ",") {
        declaration.awaitingType = true;
      } else if (char === ";") {
        declaration = null;
      } else if (char === "=" && source[index + 1] !== "=" && source[index + 1] !== ">") {
        declaration.awaitingType = false;
      }
    }

    const value = char === "=" && source[index + 1] === ">" ? "=>" : char;
    previousToken = lastToken;
    lastToken = { type: "punct", value, index };
    index += value.length;
  }

  return segmentStart ? output + source.slice(segmentStart) : source;
}

function shouldStripTypeAnnotation(
  source: string,
  scopes: Scope[],
  closedParen: Extract<Scope, { kind: "paren" }> | null,
  declaration: DeclarationState | null,
  token: SignificantToken | null,
): boolean {
  if (!token) {
    return false;
  }

  if (token.value === "?") {
    return looksLikeOptionalTypeAnnotation(source, scopes);
  }

  if (!isBindingToken(token)) {
    return false;
  }

  // Only a direct parameter can be annotated. Inside a binding pattern the
  // colon names a property alias, e.g. ({ params: { id } }: Context).
  const container = scopes[scopes.length - 1];
  if (container?.kind === "paren" && looksLikeParameterList(source, container)) {
    return true;
  }

  if (token.value === ")" && closedParen && looksLikeParameterList(source, closedParen)) return true;

  if (declaration && declaration.awaitingType && scopes.length === declaration.depth) {
    return true;
  }

  const nearestBrace = getNearestBraceScope(scopes);
  if (nearestBrace?.subtype === "class") {
    return true;
  }

  if (nearestBrace?.subtype === "object") {
    return false;
  }

  return false;
}

function looksLikeOptionalTypeAnnotation(
  source: string,
  scopes: Scope[],
): boolean {
  const container = scopes[scopes.length - 1];
  if (container?.kind === "paren" && looksLikeParameterList(source, container)) {
    return true;
  }

  const nearestBrace = getNearestBraceScope(scopes);
  if (nearestBrace?.subtype === "class") {
    return true;
  }

  if (nearestBrace?.subtype === "object") {
    return false;
  }

  return false;
}

function looksLikeParameterList(source: string, scope: Extract<Scope, { kind: "paren" }>): boolean {
  const closeIndex = findMatchingDelimiter(source, scope.openIndex, "(", ")");
  if (closeIndex === -1) {
    return false;
  }

  const nextToken = readNextSignificantToken(source, closeIndex + 1);
  const prevToken = scope.prevToken;
  const prevPrevToken = scope.prevPrevToken;

  if (!nextToken) {
    return false;
  }

  if (nextToken.value === "=>") {
    return true;
  }

  if (prevToken?.value === "function") {
    return true;
  }

  if (prevToken?.type === "word" && prevPrevToken?.value === "function") {
    return true;
  }

  if (nextToken.value === ":") {
    if (prevToken?.type === "word" && isMethodDeclarationLead(prevPrevToken)) return true;
    const end = findTypeAnnotationEnd(source, nextToken.index + 1, true).endIndex;
    return source.startsWith("=>", end);
  }

  if (nextToken.value === "{" && prevToken?.type === "word" && !CONTROL_FLOW_KEYWORDS.has(prevToken.value)) {
    return true;
  }

  return false;
}

function findTypeAnnotationEnd(source: string, start: number, returnType: boolean): {
  endIndex: number;
  preserveSpace: boolean;
  isTypedPosition: boolean;
} {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let angleDepth = 0;
  let sawContent = false;

  for (let index = start; index < source.length;) {
    const char = source[index];

    if (startsLineComment(source, index)) {
      index = skipLineComment(source, index);
      continue;
    }

    if (startsBlockComment(source, index)) {
      index = skipBlockComment(source, index);
      continue;
    }

    if (isQuote(char)) {
      sawContent = true;
      index = skipQuotedLiteral(source, index);
      continue;
    }

    if (isWhitespace(char)) {
      index += 1;
      continue;
    }

    if (char === "(") {
      sawContent = true;
      parenDepth += 1;
      index += 1;
      continue;
    }

    if (char === ")") {
      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
        return {
          endIndex: index,
          preserveSpace: false,
          isTypedPosition: sawContent,
        };
      }

      sawContent = true;
      parenDepth = Math.max(0, parenDepth - 1);
      index += 1;
      continue;
    }

    if (char === "[") {
      sawContent = true;
      bracketDepth += 1;
      index += 1;
      continue;
    }

    if (char === "]") {
      sawContent = true;
      bracketDepth = Math.max(0, bracketDepth - 1);
      index += 1;
      continue;
    }

    if (char === "{") {
      if (sawContent && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
        return {
          endIndex: index,
          preserveSpace: hasTrailingSpace(source, start, index),
          isTypedPosition: sawContent,
        };
      }

      sawContent = true;
      braceDepth += 1;
      index += 1;
      continue;
    }

    if (char === "}") {
      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
        return {
          endIndex: index,
          preserveSpace: false,
          isTypedPosition: sawContent,
        };
      }

      sawContent = true;
      braceDepth = Math.max(0, braceDepth - 1);
      index += 1;
      continue;
    }

    if (char === "<") {
      sawContent = true;
      angleDepth += 1;
      index += 1;
      continue;
    }

    if (char === ">") {
      sawContent = true;
      angleDepth = Math.max(0, angleDepth - 1);
      index += 1;
      continue;
    }

    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
      if (char === "," || char === ";") {
        return {
          endIndex: index,
          preserveSpace: false,
          isTypedPosition: sawContent,
        };
      }

      if (char === "=" && source[index + 1] !== "=" && (returnType || source[index + 1] !== ">")) {
        return {
          endIndex: index,
          preserveSpace: hasTrailingSpace(source, start, index),
          isTypedPosition: sawContent,
        };
      }
    }

    sawContent = true;
    index += 1;
  }

  return {
    endIndex: source.length,
    preserveSpace: false,
    isTypedPosition: sawContent,
  };
}

function classifyBraceScope(token: SignificantToken | null, pendingClassBrace: boolean): "block" | "class" | "object" {
  if (pendingClassBrace) {
    return "class";
  }

  if (!token) {
    return "object";
  }

  if (token.type === "word") {
    return token.value === "return" ? "object" : "block";
  }

  if (token.value === "=" || token.value === "(" || token.value === "[" || token.value === "{" || token.value === "," || token.value === ":" || token.value === "?") {
    return "object";
  }

  return "block";
}

function getNearestBraceScope(scopes: Scope[]): Extract<Scope, { kind: "brace" }> | null {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index];
    if (scope.kind === "brace") {
      return scope;
    }
  }

  return null;
}

function popScope<K extends Scope["kind"]>(scopes: Scope[], kind: K): Extract<Scope, { kind: K }> | null {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index];
    if (scope.kind === kind) {
      scopes.splice(index, 1);
      return scope as Extract<Scope, { kind: K }>;
    }
  }

  return null;
}

function readNextSignificantToken(source: string, start: number): SignificantToken | null {
  for (let index = start; index < source.length;) {
    if (startsLineComment(source, index)) {
      index = skipLineComment(source, index);
      continue;
    }

    if (startsBlockComment(source, index)) {
      index = skipBlockComment(source, index);
      continue;
    }

    const char = source[index];
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }

    if (isIdentifierStart(char)) {
      const end = readIdentifier(source, index);
      return {
        type: "word",
        value: source.slice(index, end),
        index,
      };
    }

    if (char === "=" && source[index + 1] === ">") {
      return {
        type: "punct",
        value: "=>",
        index,
      };
    }

    return {
      type: "punct",
      value: char,
      index,
    };
  }

  return null;
}

function isBindingToken(token: SignificantToken): boolean {
  if (token.type === "word") {
    return true;
  }

  return token.value === ")" || token.value === "]" || token.value === "}";
}

function hasTrailingSpace(source: string, start: number, end: number): boolean {
  for (let index = end - 1; index >= start; index -= 1) {
    if (isWhitespace(source[index])) {
      return true;
    }

    return false;
  }

  return false;
}

function isMethodDeclarationLead(token: SignificantToken | null): boolean {
  if (!token) {
    return true;
  }

  if (token.type === "word") {
    return token.value === "async";
  }

  return token.value === "{" || token.value === "," || token.value === ";" || token.value === "*";
}

function isWhitespace(char: string): boolean {
  return char === " " || char === "\n" || char === "\r" || char === "\t";
}

function isQuote(char: string): boolean {
  return char === '"' || char === "'" || char === "`";
}

function readIdentifier(source: string, start: number): number {
  let index = start + 1;

  while (index < source.length && /[A-Za-z0-9_$]/.test(source[index])) {
    index += 1;
  }

  return index;
}

function startsLineComment(source: string, index: number): boolean {
  return source[index] === "/" && source[index + 1] === "/";
}

function startsBlockComment(source: string, index: number): boolean {
  return source[index] === "/" && source[index + 1] === "*";
}
