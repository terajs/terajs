import type { IRElementNode } from "@terajs/compiler";
import { signal } from "@terajs/reactivity";
import { describe, expect, it } from "vitest";
import { bindDirectPropSource, bindProp } from "./bindings";
import { disposeNodeTree } from "./dom";
import { jsx } from "./jsx-runtime";
import { renderIRNode } from "./renderFromIR";

describe("native form values", () => {
    it("selects the bound option at first render, after an edit and on clear", () => {
        const choice = signal<string | number | null>("b");
        const node: IRElementNode = {
            type: "element",
            tag: "select",
            props: [
                { kind: "static", name: "name", value: "choice" },
                {
                    kind: "bind",
                    name: "value",
                    value: "choice",
                    binding: { kind: "simple-path", segments: ["choice"] }
                }
            ],
            children: ["a", "b", "0", ""].map(value => ({
                type: "element",
                tag: "option",
                props: [{ kind: "static", name: "value", value }],
                children: []
            }))
        };
        const select = renderIRNode(node, { choice }) as HTMLSelectElement;
        const form = document.createElement("form");
        form.append(select);
        expect(select.value).toBe("b");
        expect(new FormData(form).get("choice")).toBe("b");

        select.value = "a";
        choice.set("a");
        choice.set("b");
        expect(select.value).toBe("b");
        choice.set(0);
        expect(select.value).toBe("0");
        choice.set("missing");
        expect(select.selectedIndex).toBe(-1);
        expect(new FormData(form).has("choice")).toBe(false);
        choice.set(null);
        expect(select.selectedIndex).toBe(3);
        expect(select.hasAttribute("value")).toBe(false);
        disposeNodeTree(select);
        choice.set("a");
        expect(select.selectedIndex).toBe(3);
    });

    it("resolves JSX bindings against the finished children", () => {
        const choice = signal("b");
        const select = jsx("select", {
            value: () => choice(),
            children: [jsx("option", { children: "a" }), jsx("option", { children: "b" })]
        }) as HTMLSelectElement;
        expect(select.value).toBe("b");
        choice.set("a");
        expect(select.value).toBe("a");

        const area = jsx("textarea", { value: () => "", children: "fallback" }) as HTMLTextAreaElement;
        expect(area.value).toBe("");
        expect(area.defaultValue).toBe("fallback");
    });

    it("matches options that arrive or change later and stops on disposal", async () => {
        const select = document.createElement("select");
        const choice = signal("b");
        bindDirectPropSource(select, "value", choice);
        select.append(new Option("A", "a"), new Option("B", "b"));
        await Promise.resolve();
        expect(select.value).toBe("b");

        choice.set("c");
        expect(select.selectedIndex).toBe(-1);
        select.options[0].value = "c";
        await Promise.resolve();
        expect(select.value).toBe("c");

        disposeNodeTree(select);
        select.replaceChildren(new Option("A", "a"), new Option("C", "c"));
        await Promise.resolve();
        expect(select.value).toBe("a");
    });

    it("preserves native defaults without a binding and does not collapse multiple selections", () => {
        const single = jsx("select", {
            children: [jsx("option", { children: "a" }), jsx("option", { selected: true, children: "b" })]
        }) as HTMLSelectElement;
        expect(single.value).toBe("b");
        const multiple = document.createElement("select");
        multiple.multiple = true;
        multiple.append(new Option("A", "a", true, true), new Option("B", "b", true, true));
        bindProp(multiple, "value", () => "b");
        expect(Array.from(multiple.selectedOptions, option => option.value)).toEqual(["a", "b"]);
    });
});
