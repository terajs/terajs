---
"@terajs/router": patch
---

Isolate prefetched modules and data by router. Skip speculative loads for routes with middleware, including guarded parents. Run parent guards before child guards on navigation and stop redirects that revisit a destination.
