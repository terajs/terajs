---
"@terajs/renderer-web": patch
---

Use server snapshots only for the first render attempt. A failed link prefetch no longer causes an unhandled rejection or prevents another interaction from retrying.
