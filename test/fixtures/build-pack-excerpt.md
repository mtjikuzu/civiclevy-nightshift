# Registry build pack (excerpt)

## 5. Build backlog

### R5 · Duplicate prevention

**R5b · Explain possible matches** | 35 min | Depends on R5a

Apply the name rule and prior rejection screening. Persist review candidates, reasons and independent resolutions by revision. Outside scope are statistical matching and automatic consolidation.

- Given different numbers and names differing by one letter in a long name, when screened, then a review candidate appears. A two-edit difference alone does not qualify.
- Given two candidates, when one is dismissed with a reason, then the other still blocks approval and correction invalidates earlier clearances.

### R6 · Registration decisions

**R6a · Submit and hold** | 40 min | Depends on R5b

Expose submit, review queue, duplicate resolution and withdrawal. Pin the edition, validate completeness, reserve exact keys and move possible matches to Held. Supply the check gate that R11 will populate. Outside scope are approval and external checks.

- Given complete unique and uncertain drafts, when submitted, then one is Submitted and the other Held. Only a scoped reviewer can resolve it.
- Given a held submission, when withdrawn, then its reservation is released and its history survives. Missing evidence never enters the queue.

**R6b · Return, reject and resubmit** | 35 min | Depends on R6a

Enforce independent decisions across all contributors. Require reasons, retain prior versions and allow correction and resubmission within the original lineage. Outside scope are appeal and exceptional override.

- Given a contributor with a checker role or another office's checker, when either tries to decide, then access is denied.
- Given a reasoned rejection, when the owner corrects and resubmits, then the previous rejection remains readable, checks rerun and no TIN yet exists. A blank rejection reason fails.

**R6c · Complete full registration** | 45 min | Depends on R6b, R4b

Recheck the submitted revision and complete an independent approval atomically with party, TIN, active taxpayer, owner binding and both history events. Provide scoped lookup by TIN and own profile. Outside scope are automatic tax activation and printing.

- Given a clear submission, when a different authorised checker approves twice with the same key, then one active taxpayer, one TIN and one sequence of decisions exist.
- Given a hold, stale review or interrupted commit, when approval is attempted, then no additional taxpayer or usable TIN exists.

**R6d · Amend the same profile** | 35 min | Depends on R6c

Use the application workflow for allowed profile changes, basing each proposal on the current approved revision. Outside scope are identity replacement and ownership transfer.

- Given an approved address, when a new address is proposed, then the old address stays effective until independent completion and the TIN remains unchanged.
- Given competing amendments, when one completes first, then the other conflicts. An attempted identity change is refused.

### R7 · Tax-type registration

**R7a · Offer eligible choices** | 35 min | Depends on R6d

Apply section 4 to selections at onboarding and later requests. Show eligibility and safe reasons. Recheck affected registrations on amendment. Outside scope are storing decisions and generating obligations.

- Given turnover of 99,999.99, 100,000 and 500,000 for eligible businesses, when VAT is evaluated, then results are refused, voluntary only and directly eligible.

### Registry stretch · only after R14b passes

**S1a · Choose the check algorithm** | 30 min | Depends on R4a

Make the TIN check rule a named pack setting with three choices: weighted mod 11 with a weight list, Luhn, and ISO 7064 Mod 97-10.

- Given each algorithm on a blank test database, when serials 1, 5, 6, 12,345,678 and 99,999,999 are issued, then the results match the published vectors.

**S2a · Answer public validity checks** | 40 min | Depends on R14b

Expose one unauthenticated read that takes a TIN and returns active or not active.

### VAT stretch · only after R14b passes

**V1 · Create the monthly obligation** | 40 min | Depends on R14b

Use VAT activation and monthly processing to create unique open periods and due dates.

## 6. Journey tests
