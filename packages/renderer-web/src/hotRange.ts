// Only hot-enabled components need a stable address. A fragment itself is
// emptied on insertion, and an edit can change the number of root nodes.
const ends = /* @__PURE__ */ new WeakMap<Node, Comment>();

export function createHotRange(output: Node) {
  const doc = output.ownerDocument ?? document;
  const start = doc.createComment("hot");
  const end = doc.createComment("/hot");
  const fragment = doc.createDocumentFragment();
  fragment.append(start, output, end);
  ends.set(start, end);
  return { start, end, fragment };
}

export function hotRangeEnd(start: Node): Comment | undefined {
  return start.nodeType === 8 ? ends.get(start) : undefined;
}

export function moveHotRange(parent: Node, start: Node, end: Comment, anchor: Node | null): void {
  if (start.parentNode === parent && (start === anchor || end.nextSibling === anchor)) return;
  const range = end.ownerDocument.createRange();
  range.setStartBefore(start);
  range.setEndAfter(end);
  parent.insertBefore(range.extractContents(), anchor);
}

export function clearHotRange(start: Node, end: Comment, remove: (node: Node) => void): void {
  if (start.parentNode !== end.parentNode) return;
  while (start.nextSibling && start.nextSibling !== end) remove(start.nextSibling);
}
