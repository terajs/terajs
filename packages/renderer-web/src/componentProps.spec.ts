import { expect, it } from "vitest";
import { computed, signal, state } from "@terajs/reactivity";
import { component } from "@terajs/runtime";
import { clear } from "./dom";
import { renderIRNode } from "./renderFromIR";

type Presentation = { href?: string };

it.each([
  { source: "signal", create: signal<Presentation>, expression: "prompt() || {}" },
  { source: "state", create: state<Presentation>, expression: "prompt.get() || {}" }
])("propagates nested primitive props derived from a replaced presentation object ($source)", async ({
  create, expression
}) => {
  const prompt = create({ href: "/migrations/active/resume" });
  const Dialog = component<{ open: boolean }>({ name: "NestedDialog" }, (props) => {
    const open = computed(() => Boolean(props.open));
    return renderIRNode({
      type: "if",
      condition: "open.get()",
      then: [{
        type: "element",
        tag: "section",
        props: [],
        children: [{ type: "text", value: "Resume" }]
      }],
      else: []
    }, { open })!;
  });
  const ResumePrompt = component<{ presentation: Presentation }>({ name: "ResumePrompt" }, (props) => {
    const presentation = computed(() => props.presentation || {});
    return renderIRNode({
      type: "element",
      tag: "Dialog",
      props: [{ kind: "bind", name: "open", value: "Boolean(presentation.get().href)" }],
      children: []
    }, { presentation, __components: { Dialog } })!;
  });

  const host = document.createElement("div");
  host.appendChild(renderIRNode({
    type: "element",
    tag: "ResumePrompt",
    props: [{ kind: "bind", name: "presentation", value: expression }],
    children: []
  }, { prompt, __components: { ResumePrompt } })!);

  try {
    expect(host.querySelector("section")?.textContent).toBe("Resume");
    prompt.set({});
    await Promise.resolve();
    expect(host.querySelector("section")).toBeNull();
    prompt.set({ href: "/migrations/next/resume" });
    await Promise.resolve();
    expect(host.querySelector("section")?.textContent).toBe("Resume");
  } finally {
    clear(host);
  }
});
