---
"@terajs/reactivity": patch
---

Keep stopped watchers and disposed child effects from running after teardown, including during batched updates. Release subscriptions when initial setup fails, deduplicate repeated reads, and reduce production overhead for writes with a single ordinary subscriber.
