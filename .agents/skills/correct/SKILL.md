---
name: correct
description: Use on request to audit repeated corrections across PRs or conversations and move one recurring mistake into code or a reproducible check.
license: MIT
---

# Correct a recurring mistake

1. Find two independent instances in relevant review comments, commits or task conversations. Link the original failure and what resolved it. Count repeated reports of one incident once.
2. Locate the existing owner. Prefer removing the invalid path, strengthening its interface or making it fail a check near the mistake. Use prose for the judgment that remains.
3. Replay one past failure against the proposed control. Show that it rejects the old mistake and accepts a valid case. For prose changes, fix the task, starting revision and success criteria before comparing current instructions with the draft. Include a small unrelated task to check for unnecessary work. Score executable results first and compare time or tokens only when measured.
4. Report the two examples, the evidence and the smallest change worth keeping. Follow the repository's authorization and test rules.

Adapted from [Lauren Tan's pstack skill](https://github.com/cursor/plugins/blob/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack/skills/correct/SKILL.md) under the [MIT license](LICENSE).
