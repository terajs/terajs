---
"@terajs/runtime": patch
---

Preserve pending edits when multiple queue instances share an atomic storage adapter. Flushing an older edit no longer removes unrelated changes or a newer replacement.
