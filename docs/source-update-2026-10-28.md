# 1.3 source preview — 2026-10-28

The main branch now contains an independent public platform snapshot, version `1.3.0-next.0`, with Group Studio source version `3.0.0-beta.124`.

## Scope

- Task interaction and authorization, including explicit permission selection, bounded workspace operations and confirmation recovery.
- Exact-scope Feishu authorization, reusable account association and safe connection diagnostics.
- Local personal automation state, scheduling, recovery and calendar/run-history presentation.
- Group consultation, pending interactions and persistent task recovery.
- Task/schedule storage decomposition and optional governed-asset SQLite persistence. The local distribution keeps its existing JSON asset-store default.

The public local-account implementation remains authoritative: password hashing, session revalidation, local identity recovery, loopback-only access, separate application/data identity and disabled automatic updates are preserved. Business employees, Skills, credentials, prompts, provider routes, organization data and character assets are not included. Users configure their own approved assets, model providers and external-system permissions.

## Validation

- Center and Desktop frontend production builds.
- Six local installation/authentication/isolation tests, including real HTTP login, revalidation, empty catalogs and logout.
- Prior public task-database upgrade and repeated reopen with synthetic records.
- Focused task authorization, personal automation, governed-asset persistence, group consultation and task/schedule repository regressions.
- Focused Desktop identity, Feishu authorization, device timing/transport and automation/interaction presentation regressions.
- Candidate source credential and private-content scans; relative module closure and Git whitespace checks.

Tests use synthetic fixtures. No live enterprise login, Feishu writeback or model/business execution is claimed. Broader populated-store migration, GUI acceptance, Windows execution and signed/notarized installers remain unverified. A missing character-resource reference is deliberately excluded from the public package configuration.

## Installation and release boundary

Use the source installation instructions in [current state](current-state.md). This update does not publish a new installer or Release tag. Existing v1.2.0 attachments and the 1.2 demonstration video remain unchanged. They do not contain this source preview.

The source history stays independent. Private development history, deployment configuration, installation state, local audit files and generated media/package intermediates are excluded. License and third-party notices are retained.

Retained compatibility: the existing local-account login endpoint and identity projection remain part of the public installation contract. They are not an external enterprise identity adapter or a substitute for target-system authorization.
