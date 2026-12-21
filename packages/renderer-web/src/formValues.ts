const textInputTypes = new Set(["text", "search", "tel", "url", "email", "password"]);

// Options and textarea fallback text can overwrite a value set before insertion.
export function valueNeedsChildren(el: Element): boolean {
    return el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
}

function syncSelection(select: HTMLSelectElement, next: string): void {
    // No selection and an option with value="" both read back as "".
    if (!select.multiple && (select.value !== next || (next === "" && select.selectedIndex === -1))) {
        select.value = next;
    }
}

export function syncControlValue(el: Element, next: string): void {
    if (el instanceof HTMLSelectElement) {
        syncSelection(el, next);
        return;
    }
    if (el instanceof HTMLTextAreaElement) {
        // The browser reads line endings back as LF. Preserve the caret on an echo.
        if (next.includes("\r")) next = next.replace(/\r\n?/g, "\n");
    } else if (!(el instanceof HTMLInputElement && textInputTypes.has(el.type))) {
        return;
    }
    if (el.value !== next) el.value = next;
}

// Option lists can change without the bound value changing. Only watch this
// select's options, ignoring writes to the select's own value attribute.
export function watchSelectOptions(select: HTMLSelectElement): () => void {
    const observer = new MutationObserver(records => {
        if (records.some(record => record.type !== "attributes" || record.target !== select)) {
            syncSelection(select, select.getAttribute("value") ?? "");
        }
    });
    observer.observe(select, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ["value"]
    });
    return () => observer.disconnect();
}
