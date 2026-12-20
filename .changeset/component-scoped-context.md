---
"@terajs/app": minor
"@terajs/runtime": minor
"@terajs/renderer-web": patch
"@terajs/shared": patch
---

Add collision-safe component scopes with `provide(value)` and `use(ProviderComponent)`. Scopes follow actual component ancestry through conditional branches, keyed loops, multiple roots, and persisted nested route outlets while retaining keyed `provide` and `inject` compatibility. Missing component providers fail closed with an ownership error.
