import { skipStringLiteral } from "./compileScriptLexing.js";
import { tokenizeScript, type Token } from "./tokenizeScript.js";

function closingToken(tokens: Token[], start: number): number {
  const open = tokens[start].value;
  const close = open === "(" ? ")" : open === "[" ? "]" : "}";
  let depth = 1;
  for (let i = start + 1; i < tokens.length; i++) {
    if (tokens[i].value === open) depth++;
    if (tokens[i].value === close && --depth === 0) return i;
  }
  throw new SyntaxError(`Unclosed "${open}" in route load or its helpers.`);
}

function expressionEnd(tokens: Token[], start: number, end: number): number {
  for (let i = start; i < end; i++) {
    const value = tokens[i].value;
    if ("([{".includes(value)) i = closingToken(tokens, i);
    else if (",;)]}".includes(value)) return i;
  }
  return end;
}

function visitBindings(
  tokens: Token[],
  start: number,
  end: number,
  bind: (name: string) => void,
  onDefault?: (from: number, to: number) => void,
) {
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (token.value === "=") {
      const stop = expressionEnd(tokens, i + 1, end);
      onDefault?.(i + 1, stop);
      i = stop - 1;
    } else if (token.type === "identifier" && tokens[i + 1]?.value !== ":") {
      bind(token.value);
    }
  }
}

export function visitPatternBindings(tokens: Token[], start: number, bind: (name: string) => void) {
  visitBindings(tokens, start + 1, closingToken(tokens, start), bind);
}

// Only free references can pull another declaration out of component setup.
// Parameters (including aliases), local variables and property names are not captures.
export function visitReferences(source: string, reference: (name: string) => void): void {
  function visit(tokens: Token[], start: number, end: number, locals: Set<string>) {
    function bind(from: number, until: number, scope: Set<string>) {
      visitBindings(tokens, from, until, name => scope.add(name),
        (first, last) => visit(tokens, first, last, scope));
    }

    for (let i = start; i < end; i++) {
      const { type, value } = tokens[i];
      const next = tokens[i + 1]?.value;
      if (value[0] === "`") {
        skipStringLiteral(value, 0, expression => {
          const inner = tokenizeScript(expression);
          visit(inner, 0, inner.length - 1, locals);
        });
        continue;
      }

      if (value === "const" || value === "let" || value === "var" || value === "class") {
        const last = next === "{" || next === "[" ? closingToken(tokens, i + 1) : i + 1;
        bind(i + 1, last + 1, locals);
        i = last;
        continue;
      }

      if (value === "function" || value === "(" || next === "=>") {
        let first = i;
        if (value === "function") {
          first++;
          if (tokens[first]?.type === "identifier") locals.add(tokens[first++].value);
        }
        const parens = tokens[first]?.value === "(";
        const last = parens ? closingToken(tokens, first) : first;
        const arrow = tokens[last + 1]?.value === "=>";
        if (value === "function" || arrow) {
          const inner = new Set(locals);
          bind(parens ? first + 1 : first, parens ? last : first + 1, inner);
          const body = last + (arrow ? 2 : 1);
          if (tokens[body]?.value === "{") {
            const close = closingToken(tokens, body);
            visit(tokens, body + 1, close, inner);
            i = close;
          } else {
            const stop = expressionEnd(tokens, body, end);
            visit(tokens, body, stop, inner);
            i = stop - 1;
          }
          continue;
        }
      }

      if (value === "{") {
        const close = closingToken(tokens, i);
        visit(tokens, i + 1, close, new Set(locals));
        i = close;
        continue;
      }

      if (type !== "identifier" || locals.has(value)) continue;
      const previous = tokens[i - 1]?.value;
      if (previous === "." && tokens[i - 2]?.value !== ".") continue;
      if (next === ":" && (previous === "{" || previous === ",")) continue;
      reference(value);
    }
  }

  const tokens = tokenizeScript(source);
  visit(tokens, 0, tokens.length - 1, new Set());
}
