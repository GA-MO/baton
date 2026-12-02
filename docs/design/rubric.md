# Rubric for own-browser design candidates

Score each criterion 1 to 5 with one line of evidence pointing at the candidate's files.

1. **Agent ergonomics.** An agent that knows ego-browser can switch with little relearning. One `run` call can do a whole multi-step flow. Errors (ambiguous selector, element missing, page changed) tell the agent exactly what to do next.
2. **Cross-invocation correctness under concurrency.** Page labels, snapshot refs and task spaces survive across processes. Two agents running `ownb run` at once cannot corrupt each other's state or touch each other's pages. Stale refs fail loudly instead of acting on the wrong element. Evidence must be measured or prototyped, not asserted.
3. **Privacy and safety invariants.** Allowlist-only import, no decryption, no Keychain, no passwords, refuses import while the browser runs, local only. Invariants encoded in structure (types, file layout, refusals) rather than prose.
4. **Resource footprint (user requirement).** One shared Chrome, no resident daemon unless measured to pay off, minimal dependencies, pages closed on finish. Judge on the candidate's measured numbers (startup wall time, peak RSS, dependency size) and on whether the measurements look trustworthy.
5. **Interface depth and simplicity.** Small public surface hiding real capability. Short call chains (three files or fewer to trace a flow). Realistic implementation size for one owner. No shallow modules, leakage, temporal decomposition, or pass-throughs.
6. **Lifecycle idempotence.** start, stop, import, finish, and a crashed `run` all converge to a clean state when repeated or interrupted.

Recommend a base and name the one or two ideas from the other candidate worth grafting.
