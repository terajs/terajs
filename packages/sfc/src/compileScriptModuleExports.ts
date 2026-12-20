import {
  findMatchingDelimiter,
  matchKeyword,
  readIdentifier,
  skipLiteralOrComment,
  skipTrivia,
} from "./compileScriptLexing.js";
import { findStatementEnd, splitTopLevelArguments } from "./compileScriptStatementUtils.js";
import { visitReferences } from "./compileScriptReferences.js";
import type { Token } from "./tokenizeScript.js";

export interface HoistedModuleExports {
  body: string;
  moduleCode: string;
}

function consumeTrailingLineBreak(source: string, start: number): number {
  let end = start;
  while (end < source.length && (source[end] === " " || source[end] === "\t")) {
    end += 1;
  }
  if (source[end] === "\r" && source[end + 1] === "\n") return end + 2;
  if (source[end] === "\r" || source[end] === "\n") return end + 1;
  return end;
}

function readLoadFunctionExport(source: string, start: number): number | null {
  let cursor = skipTrivia(source, start + "export".length);
  if (matchKeyword(source, cursor, "async")) {
    cursor = skipTrivia(source, cursor + "async".length);
  }
  if (!matchKeyword(source, cursor, "function")) return null;

  const name = readIdentifier(source, cursor + "function".length);
  if (name?.value !== "load") return null;

  return readFunctionEnd(source, name.end);
}

function readFunctionEnd(source: string, afterName: number): number | null {
  let cursor = skipTrivia(source, afterName);
  if (source[cursor] !== "(") return null;
  const parametersEnd = findMatchingDelimiter(source, cursor, "(", ")");
  if (parametersEnd < 0) return null;

  cursor = skipTrivia(source, parametersEnd + 1);
  if (source[cursor] !== "{") return null;
  const bodyEnd = findMatchingDelimiter(source, cursor, "{", "}");
  if (bodyEnd < 0) return null;
  const statementEnd = source[bodyEnd + 1] === ";" ? bodyEnd + 2 : bodyEnd + 1;
  return consumeTrailingLineBreak(source, statementEnd);
}

function readLoadVariableExport(source: string, start: number): number | null {
  const declarationStart = skipTrivia(source, start + "export".length);
  if (!matchKeyword(source, declarationStart, "const")) return null;
  const name = readIdentifier(source, declarationStart + "const".length);
  if (name?.value !== "load") return null;
  const end = findStatementEnd(source, declarationStart);
  if (splitTopLevelArguments(source.slice(name.end, end)).length > 1) {
    throw new SyntaxError("Declare route load separately from other component bindings.");
  }
  return consumeTrailingLineBreak(source, end);
}

export function hoistRouteModuleExports(source: string): HoistedModuleExports {
  if (!source.includes("export") || !source.includes("load")) return { body: source, moduleCode: "" };
  let depth = 0;
  let cursor = 0;

  while (cursor < source.length) {
    const ch = source[cursor];
    const next = skipLiteralOrComment(source, cursor);
    if (next !== cursor) {
      cursor = next;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      cursor += 1;
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      cursor += 1;
      continue;
    }

    if (ch === "e" && depth === 0 && matchKeyword(source, cursor, "export")) {
      const end = readLoadFunctionExport(source, cursor) ?? readLoadVariableExport(source, cursor);
      if (end !== null) {
        return {
          body: (source.slice(0, cursor) + source.slice(end)).trim(),
          moduleCode: source.slice(cursor, end).trim(),
        };
      }
    }
    cursor++;
  }

  return { body: source, moduleCode: "" };
}

interface HelperRange {
  start: number;
  end: number;
}

function setupCapture(name: string): never {
  throw new SyntaxError(
    `Route load cannot use "${name}" from component setup. Pass data through the loader context or import a module helper.`
  );
}

// A declaration is safe to lift only if evaluating it creates no mutable
// instance state and runs no setup code. Never move a whole multi-binding const.
function isStaticInitializer(value: string): boolean {
  if (/^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(value)) return true;
  if (value[0] === "'" || value[0] === '"' || (value[0] === "`" && !value.includes("${"))) {
    return skipLiteralOrComment(value, 0) === value.length;
  }

  const start = matchKeyword(value, 0, "async") ? skipTrivia(value, 5) : 0;
  if (matchKeyword(value, start, "function")) {
    const after = start + "function".length;
    return readFunctionEnd(value, readIdentifier(value, after)?.end ?? after) === value.length;
  }

  const paramsEnd = value[start] === "("
    ? findMatchingDelimiter(value, start, "(", ")") + 1
    : readIdentifier(value, start)?.end;
  return !!paramsEnd && value.startsWith("=>", skipTrivia(value, paramsEnd))
    && splitTopLevelArguments(value).length === 1;
}

function helperRange(source: string, tokens: Token[], index: number): HelperRange {
  const keyword = tokens[index];
  const name = tokens[index + 1];
  const start = keyword.index - keyword.value.length;
  if (keyword.value === "function") {
    const end = readFunctionEnd(source, name.index);
    if (end === null) return setupCapture(name.value);
    const previous = tokens[index - 1];
    return { start: previous?.value === "async" ? previous.index - 5 : start, end };
  }

  if (keyword.value === "const" && tokens[index + 2]?.value === "=") {
    const end = findStatementEnd(source, start);
    const value = source.slice(tokens[index + 2].index, end).trim().replace(/;$/, "").trimEnd();
    if (isStaticInitializer(value)) return { start, end };
  }

  return setupCapture(name.value);
}

const setupBindings = new Set(["props", "slots", "emit", "ctx"]);

export function resolveRouteHelpers(
  route: HoistedModuleExports,
  tokens: Token[],
  declarations: Map<string, number>,
  imports: string[],
): HoistedModuleExports {
  const { body, moduleCode } = route;
  const helpers = new Map<string, HelperRange>();
  function include(name: string) {
    if (helpers.has(name)) return;
    const index = declarations.get(name);
    if (index === undefined) {
      if (setupBindings.has(name) && !imports.includes(name)) setupCapture(name);
      return;
    }

    if (tokens[index + 1].type !== "identifier") setupCapture(name);
    const range = helperRange(body, tokens, index);
    helpers.set(name, range);
    visitReferences(body.slice(range.start, range.end), include);
  }

  visitReferences(moduleCode, include);
  if (!helpers.size) return route;

  // Preserve declaration order and keep helpers visible to the setup return
  // object. They are emitted once, not re-created by a second setup call.
  let cursor = 0;
  let setup = "";
  let shared = "";
  for (const { start, end } of [...helpers.values()].sort((a, b) => a.start - b.start)) {
    setup += body.slice(cursor, start);
    shared += body.slice(start, end).trim() + "\n";
    cursor = end;
  }

  return { body: (setup + body.slice(cursor)).trim(), moduleCode: shared + moduleCode };
}
