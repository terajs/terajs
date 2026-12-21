import { describe, expect, it, vi } from "vitest";
import type { IRElementNode, IRForNode, IRIfNode } from "@terajs/compiler";
import {
  applyHMRUpdate, component, getCurrentContext, onCleanup, onMounted, onUnmounted
} from "@terajs/runtime";
import { signal } from "@terajs/reactivity";
import { mount, unmount } from "./mount";
import { renderIRNode } from "./renderFromIR";

function fragment(...values: string[]) {
  const result = document.createDocumentFragment();
  for (const value of values) {
    const node = document.createElement("span");
    node.textContent = value;
    result.append(node);
  }
  return result;
}

describe("component hot reload", () => {
  it("replaces all live ranges, keeping equal display names and removed instances isolated", () => {
    const id = "/a/Card.tera";
    const events: string[] = [];
    const version = (v: string) => ({ label }: { label: string }) => {
      const name = label + v;
      onMounted(() => events.push("mount " + name));
      onUnmounted(() => events.push("unmount " + name));
      onCleanup(() => events.push("dispose " + name));
      return () => fragment(label, v);
    };
    const Card = component({ name: "Card", hmrId: id }, version("1"));
    const Other = component({ name: "Card", hmrId: "/b/Card.tera" }, version("b"));
    const roots = ["A", "B", "C"].map(label => {
      const root = document.createElement("div");
      mount(label === "C" ? Other : Card, root, { label });
      return root;
    });
    const texts = () => roots.map(root => root.textContent);
    expect(texts()).toEqual(["A1", "B1", "Cb"]);
    applyHMRUpdate(id, version("2"), {});
    expect(texts()).toEqual(["A2", "B2", "Cb"]);
    unmount(roots[1]);
    applyHMRUpdate(id, version("3"), {});
    expect(texts()).toEqual(["A3", "", "Cb"]);
    expect(roots[0].querySelectorAll("span")).toHaveLength(2);
    roots.forEach(root => unmount(root));
    applyHMRUpdate(id, version("4"), {});
    for (const action of ["mount", "unmount", "dispose"]) {
      expect(events.filter(event => event.startsWith(action)).sort()).toEqual(
        ["A1", "A2", "A3", "B1", "B2", "Cb"].map(name => action + " " + name)
      );
    }
  });

  it("moves keyed components as a unit and stops updating removed rows", async () => {
    const id = "/Row.tera";
    const rows = signal(["A", "B"]);
    const clean = vi.fn();
    const setup = (version: string) => ({ label }: { label: string }) => {
      onCleanup(() => clean(label + version));
      return () => fragment(label, version);
    };
    const Row = component({ name: "Row", hmrId: id }, setup("1"));
    const list = {
      type: "for", each: "rows()", item: "item",
      body: [{
        type: "element", tag: "Row", children: [],
        props: ["key", "label"].map(name => ({
          kind: "bind", name, value: "item", binding: { kind: "simple-path", segments: ["item"] }
        }))
      }]
    } as IRForNode;
    const root = document.createElement("main");
    root.append(renderIRNode(list, { rows, __components: { Row } })!);
    expect(root.textContent).toBe("A1B1");
    applyHMRUpdate(id, setup("2"), {});
    const first = root.querySelector("span");
    rows.set(["B", "A"]);
    await Promise.resolve();
    expect(root.textContent).toBe("B2A2");
    expect(root.querySelectorAll("span")[2]).toBe(first);
    rows.set(["A"]);
    await Promise.resolve();
    expect(root.textContent).toBe("A2");
    applyHMRUpdate(id, setup("3"), {});
    expect(root.textContent).toBe("A3");
    rows.set([]);
    await Promise.resolve();
    expect(root.textContent).toBe("");
    expect(clean.mock.calls.flat().sort()).toEqual(["A1", "A2", "A3", "B1", "B2"]);
  });

  it("unregisters nested components after a preceding conditional tears down its own nodes", () => {
    const clean = vi.fn();
    const Child = component({ name: "Child", hmrId: "/Child.tera" }, () => {
      onCleanup(clean);
      return () => fragment("child");
    });
    const Parent = component({ name: "Parent", hmrId: "/Parent.tera" }, () => () => {
      const section = document.createElement("section");
      section.append(renderIRNode({
        type: "if", condition: "show",
        then: [{ type: "element", tag: "div", props: [], children: [] }],
        else: []
      } as IRIfNode, { show: true })!);
      section.append(renderIRNode({
        type: "element", tag: "Child", props: [], children: []
      } as IRElementNode, { __components: { Child } })!);
      return section;
    });
    const root = document.createElement("main");
    mount(Parent, root);
    expect(root.textContent).toBe("child");
    applyHMRUpdate("/Parent.tera", () => () => fragment("edited"), {});
    expect(clean).toHaveBeenCalledOnce();
    const stale = vi.fn(() => fragment("stale"));
    applyHMRUpdate("/Child.tera", stale, {});
    expect(stale).not.toHaveBeenCalled();
    expect(root.textContent).toBe("edited");
    unmount(root);
  });

  it("discards a failed render across copies and leaves the previous effects live until recovery", () => {
    const id = "/Counter.tera";
    const count = signal(0);
    const clean = vi.fn();
    const discard = vi.fn();
    const Counter = component({ name: "Counter", hmrId: id }, () => {
      onCleanup(clean);
      return () => document.createTextNode(String(count()));
    });
    const first = document.createElement("div");
    const second = document.createElement("div");
    mount(Counter, first, { fail: false });
    mount(Counter, second, { fail: true });
    expect(() => applyHMRUpdate(id, ({ fail }) => {
      onCleanup(discard);
      return () => {
        if (fail) throw new Error("bad edit");
        return fragment("uncommitted");
      };
    }, {})).toThrow("bad edit");
    expect(getCurrentContext()).toBeNull();
    expect(discard).toHaveBeenCalledTimes(2);
    expect(clean).not.toHaveBeenCalled();
    count.set(1);
    expect([first.textContent, second.textContent]).toEqual(["1", "1"]);
    applyHMRUpdate(id, () => () => fragment("fixed"), {});
    expect(clean).toHaveBeenCalledTimes(2);
    count.set(2);
    expect([first.textContent, second.textContent]).toEqual(["fixed", "fixed"]);
    unmount(first);
    unmount(second);
  });
});
