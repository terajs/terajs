import { describe, expect, it } from "vitest";
import { bindDirectPropSource, bindDirectTextSource, bindText, bindProp, bindClass, bindStyle } from "./bindings";
import { createText, createElement, disposeNodeTree } from "./dom";
import { signal } from "@terajs/reactivity";

describe("bindings", () => {
        it("bindDirectTextSource updates when signal changes and stops after disposal", () => {
                const value = signal("one");
                const node = createText("");

                bindDirectTextSource(node, value);

                expect(node.data).toBe("one");

                value.set("two");
                expect(node.data).toBe("two");

                disposeNodeTree(node);
                value.set("three");
                expect(node.data).toBe("two");
        });

    it("bindText updates when signal changes", () => {
        const count = signal(1);
        const node = createText("");

        bindText(node, () => count());

        expect(node.data).toBe("1");

        count.set(2);
        expect(node.data).toBe("2");
    });

    it("bindProp updates attributes reactively", () => {
        const id = signal("a");
        const el = createElement("div");

        bindProp(el, "id", () => id());

        expect(el.getAttribute("id")).toBe("a");

        id.set("b");
        expect(el.getAttribute("id")).toBe("b");
    });

    it("bindClass updates className reactively", () => {
        const active = signal(false);
        const el = createElement("div");

        bindClass(el, () => (active() ? "on" : "off"));

        expect(el.getAttribute("class")).toBe("off");

        active.set(true);
        expect(el.getAttribute("class")).toBe("on");
    });

    it("bindProp removes boolean attributes when false", () => {
        const enabled = signal(false);
        const el = createElement("button");

        bindProp(el, "disabled", () => enabled());

        expect(el.hasAttribute("disabled")).toBe(false);

        enabled.set(true);
        expect(el.hasAttribute("disabled")).toBe(true);

        enabled.set(false);
        expect(el.hasAttribute("disabled")).toBe(false);
    });

    it.each([false, true])("restores a checkbox to %s after a user change", (initial) => {
        const form = document.createElement("form");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.name = "option";
        form.append(input);
        document.body.append(form);

        const selected = signal(initial);
        let changes = 0;
        input.addEventListener("change", () => {
            changes++;
            selected.set(input.checked);
        });
        bindProp(input, "checked", () => selected());

        input.click();
        expect(selected()).toBe(!initial);
        expect(input.checked).toBe(!initial);

        selected.set(initial);
        expect(input.checked).toBe(initial);
        expect(input.hasAttribute("checked")).toBe(initial);
        expect(new FormData(form).has("option")).toBe(initial);
        expect(changes).toBe(1);
    });

    it("clears a directly bound checkbox on a null update and stops after disposal", () => {
        const input = document.createElement("input");
        input.type = "checkbox";
        const selected = signal<boolean | null>(false);
        bindDirectPropSource(input, "checked", selected);

        input.click();
        expect(input.checked).toBe(true);
        selected.set(null);
        expect(input.checked).toBe(false);
        expect(input.defaultChecked).toBe(false);

        disposeNodeTree(input);
        selected.set(true);
        expect(input.checked).toBe(false);
        expect(input.defaultChecked).toBe(false);
    });

    it("restores, reselects and clears a radio group after both choices were clicked", () => {
        const form = document.createElement("form");
        document.body.append(form);
        const selected = signal("");
        const changes: string[] = [];
        const [first, second] = ["a", "b"].map(value => {
            const input = document.createElement("input");
            input.type = "radio";
            input.name = "choice";
            input.value = value;
            form.append(input);
            bindProp(input, "checked", () => selected() === value);
            input.addEventListener("change", () => {
                changes.push(value);
                selected.set(value);
            });
            return input;
        });

        first.click();
        second.click();
        selected.set("a");
        expect(first.checked).toBe(true);
        expect(second.checked).toBe(false);
        expect(new FormData(form).get("choice")).toBe("a");

        second.click();
        expect(selected()).toBe("b");
        selected.set("");
        expect(new FormData(form).has("choice")).toBe(false);
        expect(changes).toEqual(["a", "b", "b"]);
    });

    it.each(["text", "search", "tel", "url", "email", "password"])(
        "restores and clears a %s input after editing",
        type => {
            const form = document.createElement("form");
            const input = document.createElement("input");
            input.type = type;
            input.name = "field";
            form.append(input);
            const value = signal<string | number | null>("initial");
            bindProp(input, "value", () => value());
            expect(input.value).toBe("initial");

            input.value = "typed";
            value.set("restored");
            expect(input.value).toBe("restored");
            expect(new FormData(form).get("field")).toBe("restored");
            value.set(0);
            expect(input.value).toBe("0");
            expect(input.defaultValue).toBe("0");
            value.set(null);
            expect(input.value).toBe("");
            expect(input.hasAttribute("value")).toBe(false);
        }
    );

    it("keeps the text selection on input echo and stops syncing on disposal", () => {
        const input = document.createElement("input");
        const value = signal("initial");
        bindDirectPropSource(input, "value", value);
        input.value = "typed";
        input.setSelectionRange(1, 3);
        value.set("typed");
        expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
        value.set("");
        expect(input.value).toBe("");
        disposeNodeTree(input);
        value.set("after");
        expect(input.value).toBe("");
    });

    it("does not assign a live text value to file inputs or change checkbox defaults", () => {
        const file = document.createElement("input");
        file.type = "file";
        bindProp(file, "value", () => "not-a-file");
        expect(file.value).toBe("");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        bindProp(checkbox, "value", () => null);
        expect(checkbox.value).toBe("on");
    });

    it("sets a textarea's initial and submitted value without replacing its default content", () => {
        const form = document.createElement("form");
        const area = document.createElement("textarea");
        area.name = "notes";
        area.defaultValue = "fallback";
        form.append(area);
        const notes = signal<string | undefined>("first\nsecond");
        bindProp(area, "value", () => notes());
        expect(area.value).toBe("first\nsecond");

        area.value = "typed";
        notes.set("restored");
        expect(new FormData(form).get("notes")).toBe("restored");
        notes.set(undefined);
        expect(area.value).toBe("");
        expect(area.hasAttribute("value")).toBe(false);
        expect(area.defaultValue).toBe("fallback");
    });

    it("keeps a textarea selection when the binding echoes the same lines", () => {
        const area = document.createElement("textarea");
        const notes = signal("");
        bindDirectPropSource(area, "value", notes);
        area.value = "one\ntwo";
        area.setSelectionRange(1, 4);
        notes.set("one\r\ntwo");
        expect([area.selectionStart, area.selectionEnd]).toEqual([1, 4]);
        notes.set("");
        expect(area.value).toBe("");
        disposeNodeTree(area);
        notes.set("after");
        expect(area.value).toBe("");
    });

    it("bindStyle updates inline styles reactively", () => {
        const color = signal("red");
        const el = createElement("div");

        bindStyle(el, () => ({ color: color() }));

        expect(el.style.color).toBe("red");

        color.set("blue");
        expect(el.style.color).toBe("blue");
    });
});
