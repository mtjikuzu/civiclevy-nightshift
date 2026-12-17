# Roadmap (excerpt)

## Extended backlog

Items run in order unless their dependencies allow otherwise.

### E0 · Rule engine | Depends on R14

Add CEL guard expressions to the country pack: an expression type, load-time type checking against a declared input schema, a per-evaluation cost limit, and pack checksum coverage.
Move one existing hard rule that is a genuine condition (not a threshold) onto it as the first user.
- Given a pack with a guard that fails type checking, when the service starts, then startup fails naming the guard.
- Given a guard that exceeds the cost limit, when evaluated, then evaluation stops with a refusal and no state changes.

### E1 · Lifecycle events and outbox | REG-049, REG-014 | Depends on R14

Lifecycle state-change events (REG-014) through a transactional outbox for registry events and cross-module tasks (REG-049), written in the same transaction as the change it announces, with at-least-once delivery and idempotent consumers.

### E2 · Profile maintenance | REG-032 to REG-037, REG-021 | Depends on E0, E1

Maintenance requests with one open request per taxpayer (REG-032), field-level diffs (REG-033), legal-form and identity-document guards (REG-034, REG-035), representatives and shared bank accounts (REG-036), downstream cascades through the outbox (REG-037), and risk-tiered verification of profile changes (REG-021).

### E3 · Suspension and reactivation | REG-038 to REG-041 | Depends on E2

Suspension pipeline, notices and reactivation monitors, completing R9's lifecycle states.

### E12 · Bring the early build up to v1.2 | REG-002, REG-003, REG-010, REG-024, REG-025 | Depends on E0

R1 to R6 were built from the build pack before v1.2 arrived; this item closes the gaps v1.2 adds to them.
- Full taxpayer taxonomy with subtype-specific mandatory fields and ISO 20275 legal-form codes (REG-003); today only individual and organisation exist.
- More exact duplicate keys (company registration number, bank account, LEI) and scored fuzzy name matching with pack-configured block and advisory thresholds, replacing the one-edit name rule (REG-010).

## Not in this backlog

The 16 SADC country packs, machine-learning risk scoring (the deterministic part of REG-018 is in R12), and anything outside the Taxpayer Registry module.
