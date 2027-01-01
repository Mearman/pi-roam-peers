# Design review record

How [design.md](../design.md) was reviewed and what each round found. Reviewers were independent: each saw only the document and a checklist, never another's findings. Each checklist was first tried on a copy with one planted defect, and its silence counted only after it had found one. A finding counted once a second reader, who had also been shown plausible false findings and refused them, could not refute it.

Checklists: completeness and consistency, adversary and failure (both on the whole document), requirements one by one (on groups of sections). Author of the design: Claude Opus 5.6. Reviewers: GPT-6.2 Sol on the whole document, Claude Sonnet 5.6 on the groups.

## Before round 1: trying the checklists

The requirements checklist missed its first planted defect (a boundary that reads one report twice). It was sharpened to work each requirement through on a small example, and then found a different one. The other two found theirs at once. The same readings reported real defects, which were fixed before round 1:

| Found | Changed |
| --- | --- |
| A stop was final only for inputs not yet placed, and an input queued in the session could start after it | The receiver holds follow-ups itself and places one at a time (T4, T18) |
| A follow-up could exceed "tasks at once", and had no outcome of its own when refused | Same limit for both, and each input has its own outcome (T3, T4) |
| What counts as the answer to an input was not defined when people write in the session, or the agent says nothing | An input ends with an answer or a reason (T5, T16) |
| Nothing said what happens when it cannot be found out whether an input was placed | The task fails with that reason (T8) |
| A refusal for now could be replayed for ever from the record, and a final one could be accepted later | The first is not recorded, the second is (T3, T7) |
| Report numbers go back when the receiver is restored from a backup | Reports have ids, and the caller reads from the start when they do not match (T13) |
| A restored receiver could run an unconfirmed task again | A start says whether it was sent before (T11) |
| A restore brings a revoked link or a used offer back | Links wait for an administrator and offers are withdrawn (section 10) |
| A stranger's refusal ended tasks on the caller, and a close whose answer was lost could not be confirmed | Only an authenticated answer ends anything, and a revoked link still gives one (L7, Q6) |
| The caller gave up closing at expiry while tasks could still run | It keeps asking until answered (L8) |
| The limits were shown only after the link was formed, and could be altered on the way | The code carries the terms, and the proof covers all of the forming (F3, F7) |
| The code's strength, the end of a repeated redemption and a link never confirmed were open | F2, F5, F6 |
| A stop did not say whether it reaches tasks handed on | It does, without waiting for them (T19) |
| The visibility table promised more than an agent's own words allow, and one count could be claimed falsely | Both said plainly (section 8, C3, section 11) |
| A session's own crash recovery can repeat a step | Said as a limit, not hidden behind "once" (sections 6.2 and 11) |
| Messages to an existing session with links of its own pass the no-chaining rule | Kept as a limit, and the offer's form says whether the place has such a way out (C4) |
| Whose administrator, which version answer counts, which addresses, size limits on the caller | Terms, Q7, Q8, Q9 |
