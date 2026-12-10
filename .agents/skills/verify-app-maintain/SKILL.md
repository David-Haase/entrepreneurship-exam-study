---
name: verify-app-maintain
description: Audit the isolated browser harness and its test entry points on request.
disable-model-invocation: true
---

# Maintain verify-app

Exercise the affected launch, drive or cleanup path through [verify-app](../verify-app/SKILL.md). For a full audit, check the [spec links](../verify-app/features/README.md) and run one live journey per feature. Re-drive any harness fix and confirm the evidence survives teardown. Run browser work on CI or the approved MacBook.

Fix the harness or its entry points. Record unrelated product gaps in [findings.md](../../../docs/findings.md). Report the paths exercised, blocked prerequisites and evidence directory.
