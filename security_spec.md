# HACKMIND AI — Firestore Zero-Trust Security Specification

This document describes intended security invariants and representative adversarial cases for the current `firestore.rules`. The rules file is authoritative. Test every material rule change with the Firestore Emulator Suite.

## 1. Data and authorization invariants

1. **Administrator isolation:** administrator access requires a verified signed-in user and an existing `/admins/{uid}` document. Client writes to `/admins` are denied. There is no hardcoded bootstrap-email fallback in the current rules. Create or change administrator records only through a trusted out-of-band process.
2. **Role separation:** `requestedRole` is not administrator or organizer approval. User-created profiles are constrained to the participant role; elevated organizer access depends on the approved role or administrator status.
3. **Private-data isolation:** public profile documents and `/users/{uid}/private/{docId}` are separate. Private documents are restricted to the owner and verified administrators under the matching rules.
4. **Verified identity:** protected writes check the Firebase Auth `email_verified` claim. Authorization is still specific to each collection and operation.
5. **Ownership and parent checks:** protected documents validate ownership and relevant parent records according to their collection-specific rules.
6. **State transitions:** hackathon, registration, submission, assignment, and evaluation updates are constrained by the allowed transitions in `firestore.rules`.
7. **Judge independence:** evaluation access is constrained by judge assignment, submission membership, organizer scope, and conflict-of-interest state.
8. **Query authorization:** list access is evaluated against the query and the applicable `resource.data` predicates. A client must issue queries that satisfy the rules; rules are not post-query filters.

## 2. Evaluation storage and authority

- V2 criterion documents are stored at `/evaluations/{evaluationId}/criteria/{criterionId}`.
- The parent V2 evaluation document has an empty `criteriaScores` list; individual criterion documents carry the criterion ID, parent IDs, judge ID, criterion name, weight, score, and update timestamp.
- Criterion documents are checked against the parent evaluation and applicable hackathon rubric by the rules.
- The application hydrates criterion documents and recomputes weighted totals when reading normalized evaluations.
- The browser remains the source of submitted evaluation data and calculated display/cache totals. The current repository does not establish a trusted server-side scoring service or authoritative server-generated ranking pipeline.

The legacy `v1_inline` format and migration helper remain for compatibility. Their presence does not mean new V2 writes use inline criterion arrays or that historical records have already been migrated.

## 3. Representative adversarial cases

These are security scenarios to retain in automated tests. Expected outcomes must be confirmed by the current emulator suite for the exact operation and payload.

1. **Privilege escalation:** a participant attempts to add `accountRole: "admin"` or an unapproved elevated role to their own profile.
2. **Administrator collection poisoning:** a signed-in non-admin attempts to create, update, or delete `/admins/{uid}`.
3. **Email-claim spoofing:** a user with `email_verified: false` attempts an operation requiring a verified identity.
4. **Private-data cross-read:** user A attempts to read user B's private profile document.
5. **Organizer ownership spoofing:** a user attempts to create a hackathon with another user's `organizerId`.
6. **Timestamp forgery:** a client supplies a creation or update timestamp that does not satisfy the rule's timestamp requirement.
7. **Invalid document ID:** a client attempts to use a malformed or oversized ID.
8. **Unexpected-field injection:** a client adds a field not permitted by the collection's schema or update allowlist.
9. **Orphaned child record:** a client creates a registration, team, submission, assignment, or evaluation with a missing or mismatched parent.
10. **Self-judging:** a team member attempts to act as an independent judge for their own submission.
11. **Terminal-state mutation:** a user attempts a forbidden mutation after a submission, evaluation, or hackathon reaches a locked state.
12. **Unscoped list access:** a user attempts to list private or role-restricted records without satisfying the applicable query constraints.

## 4. Test and deployment boundary

- Run `npx eslint firestore.rules` for static rules linting.
- Run `npm run test:rules` for the Firestore Emulator suite; this requires Java 21 or the runtime specified by the CI workflow.
- Check the CI run associated with the exact commit before describing a test suite as passing.
- Emulator tests do not deploy rules. Production deployment is a separate, explicitly approved operation.