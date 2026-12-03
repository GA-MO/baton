# Baton

To run, drive or test this checkout apart from the owner's baton, use the `verify` skill (`.claude/skills/verify/SKILL.md`).

## Landing work

Work lands on `main` directly. When a task's branch is done, fast-forward `main` to it (merge it if a fast-forward is not possible), push `main` to `origin`, and delete the task branch on `origin`. Do not leave finished work on a branch or open a PR for it.
