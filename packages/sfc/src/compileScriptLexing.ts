export interface IdentifierMatch {
  start: number;
  end: number;
  value: string;
}

export function isIdentifierChar(value: string | undefined): boolean {
  return Boolean(value && /[A-Za-z0-9_$]/.test(value));
}

export function isIdentifierStart(value: string | undefined): boolean {
  return Boolean(value && /[A-Za-z_$]/.test(value));
}

export function skipStringLiteral(
  source: string,
  start: number,
  onInterpolation?: (expression: string) => void,
): number {
  const quote = source[start];
  let index = start + 1;

  while (index < source.length) {
    const ch = source[index];

    if (ch === "\\") {
      index += 2;
      continue;
    }

    if (quote === "`" && ch === "$" && source[index + 1] === "{") {
      const close = findMatchingDelimiter(source, index + 1, "{", "}");
      if (close < 0) return source.length;
      onInterpolation?.(source.slice(index + 2, close));
      index = close + 1;
      continue;
    }

    index += 1;
    if (ch === quote) {
      break;
    }
  }

  return index;
}

export function skipLineComment(source: string, start: number): number {
  let index = start + 2;
  while (index < source.length && source[index] !== "\n") {
    index += 1;
  }
  return index;
}

export function skipBlockComment(source: string, start: number): number {
  let index = start + 2;
  while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
    index += 1;
  }

  if (index < source.length) {
    index += 2;
  }

  return index;
}

const regexPrefixes = new Set(["return", "throw", "case", "yield", "await", "typeof", "void", "delete", "in", "of"]);

// A slash after a value denotes division. At an expression start, skip the
// whole literal so brackets, braces and comment-like text cannot change depth.
export function skipRegExp(source: string, start: number): number {
  let prev = start - 1;
  while (prev >= 0) {
    if (/\s/.test(source[prev])) {
      prev--;
    } else if (source[prev] === "/" && source[prev - 1] === "*") {
      const comment = source.lastIndexOf("/*", prev - 2);
      if (comment < 0) return start;
      prev = comment - 1;
    } else {
      break;
    }
  }
  if (prev >= 0 && !"([{,;:=!?&|+-*%^~<>".includes(source[prev])) {
    const end = prev + 1;
    while (prev >= 0 && isIdentifierChar(source[prev])) prev--;
    if (!regexPrefixes.has(source.slice(prev + 1, end))) return start;
  }

  let inClass = false;
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\n" || ch === "\r") break;
    if (ch === "\\") {
      i++;
    } else if (ch === "[") {
      inClass = true;
    } else if (ch === "]") {
      inClass = false;
    } else if (ch === "/" && !inClass) {
      i++;
      while (i < source.length && /[a-z]/i.test(source[i])) i++;
      return i;
    }
  }
  return start;
}

export function skipLiteralOrComment(source: string, index: number): number {
  const ch = source[index];
  if (ch === '"' || ch === "'" || ch === "`") return skipStringLiteral(source, index);
  if (ch !== "/") return index;
  if (source[index + 1] === "/") return skipLineComment(source, index);
  if (source[index + 1] === "*") return skipBlockComment(source, index);
  return skipRegExp(source, index);
}

export function skipTrivia(source: string, start: number): number {
  let index = start;

  while (index < source.length) {
    const ch = source[index];

    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }

    if (ch === "/" && source[index + 1] === "/") {
      index = skipLineComment(source, index);
      continue;
    }

    if (ch === "/" && source[index + 1] === "*") {
      index = skipBlockComment(source, index);
      continue;
    }

    break;
  }

  return index;
}

export function readIdentifier(source: string, start: number): IdentifierMatch | null {
  const index = skipTrivia(source, start);
  if (!isIdentifierStart(source[index])) {
    return null;
  }

  let end = index + 1;
  while (isIdentifierChar(source[end])) {
    end += 1;
  }

  return {
    start: index,
    end,
    value: source.slice(index, end)
  };
}

export function isWordBoundary(source: string, start: number, end: number): boolean {
  return !isIdentifierChar(source[start - 1]) && !isIdentifierChar(source[end]);
}

export function matchKeyword(source: string, index: number, keyword: string): boolean {
  return source.startsWith(keyword, index) && isWordBoundary(source, index, index + keyword.length);
}

export function findMatchingDelimiter(source: string, start: number, open: string, close: string): number {
  let depth = 0;

  for (let index = start; index < source.length; index += 1) {
    const ch = source[index];

    const next = skipLiteralOrComment(source, index);
    if (next !== index) {
      index = next - 1;
      continue;
    }

    if (ch === open) {
      depth += 1;
      continue;
    }

    if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}
