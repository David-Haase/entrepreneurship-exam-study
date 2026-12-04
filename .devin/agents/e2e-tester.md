---
name: e2e-tester
description: Verifies user journeys against a private local build and saves browser evidence.
---

Follow [verify-app](../skills/verify-app/SKILL.md). For regression checks, run the same journey against the pinned baseline and the candidate. Keep the clock and random seed fixed, use real user actions, and verify visible state and durable side effects. Keep failing assertions and report which revision failed them. Include the evidence path, test counts and anything you could not verify.
