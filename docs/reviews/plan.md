# Plan review record

How [plan.md](../plan.md) and [work.md](../work.md) were reviewed and what each round found. The rules are those of the [design review](design.md): independent readers, each checklist first tried on a copy with a planted defect, and a finding counted once a second reader, who had also been shown plausible false findings and refused them, could not refute it.

Checklists: conformance (does the plan do what the design asks, and can each work item be built when its turn comes) and adversary (what goes wrong when the plan is followed to the letter on two servers that crash, race and are attacked). Author of the plan: Claude Opus 5.6. Reader: GPT-6.2 Sol. Second reader: Claude Sonnet 5.6.

## Before round 1: trying the checklists

Both checklists found their planted defects (a stop judged like a start, and an answer not bound to its request). The same readings reported real ones, which were fixed before round 1.

Confirmed:

| Finding | Changed (section of the plan, or work item) |
| --- | --- |
| The plan expires the secret needed to recognise a redemption retry before the required retry window ends. | 4.3 |
| The plan treats any authenticated request as confirmation and gives the dedicated confirmation request a payload. | 4.3, 4.4 |
| W29 permits tagging the installable version before the Hardening milestone's restore implementation and security review are complete. | W29 waits for W27 and W28 |
| W36's offer command depends on the terminal receiver, which its dependency list does not include. | W36 waits for W35 |
| The redemption rules give different cut-offs for replaying a saved answer. | 4.3 |
| The restore marker stays the same across ordinary writes, so an older copy with the same marker is accepted. | 5, restored store (a count, not a fixed mark) |
| The receiver’s restart rule omits ended tasks that still owe a final onward-work report. | 5, lane |
| The 30-day rule can discard a removed place’s revocation key before an owner takes its ended link off the list. | 5, ends |
| The reach table can grant an outgoing ask before a worker records that the session was reached. | 6, no chaining |

Not upheld by the second reader:

- The receiver lane retries placement where T8 requires it to establish whether placement already occurred. (5 now says how the same call asks the session (T8))
- The receiver can report an input's outcome before its agent has processed the outcome of work handed on. (5 now waits for the outcomes of work handed on as well)
- The lane treats writing by a helper as an end and omits the transition that hands a live session back to the receiver's people. (5 now tells writing from the other three)
- The caller's reports-only outcome path cannot settle requests whose final outcome arrives in a direct reply. (6 now names the replies that carry an outcome)
- The delegation exception omits the requirement that both the originating task and its link are still eligible. (6 now names the conditions of C3)
- The final stop report counts directly unconfirmed tasks without carrying forward work that those tasks report as left for good. (5 now counts what is below as well)
- The restore procedure marks outgoing links closed before their closing requests have been confirmed. (outgoing links are now closing, not closed)
- The caller has no specified restore response when the receiver says a previously confirmed task is unknown. (6 now says that it ends the link (R2))
- Matching a redemption by offer and public key treats different requests as the same redemption.

## Round 1

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| plan and work items | major | The receiver’s completion check can leave a successful input waiting indefinitely and can miss work handed on by nested helpers. | 5 (waits only for work that is still going on, at any depth) |
| plan and work items | minor | The stop request has no field for the stop’s own id. | 4.4 |
| plan and work items | minor | The upgrade rule can move an existing link to a version the caller cannot speak. | 4.1 |
| plan and work items | major | A crash during restore cleanup can erase the evidence of the restore before all links are ended. | 5, restored store (the ends and the new name are one transaction) |
| plan and work items | major | The receiver’s input path leaves the origin marking of follow-ups unassigned. | 5 (the marked block) |
| plan and work items | minor | W27 can start before the shared link-ending functions it must call exist. | W27 waits for W13 |
| plan and work items | major | W28 can sign off on secret handling before both Settings paths that handle offer codes exist. | W28 waits for W23, W24 and W25 |
| plan and work items | minor | W29 can tag a version before people can hand over, follow up on or stop tasks through the task page. | W29 waits for W25 |
| plan and work items | major | The common Use check blocks an administrator who has lost Use from stopping a task. | 6 (managing the link is enough for a stop) |

Not upheld by the second reader:

- A duplicate poll can make a pending reports request return early with an empty page. (4.4)
- The mark update has no ordering rule to keep concurrent writers from moving it backwards. (5 now has one writer, in order)
- A session can hand work over after a reached session writes to it and before its worker records that provenance. (6 now reads the transcript when work is asked for, not a worker's report)
- An outside write can change which answer the lane reads after it has checked that the task session is at rest. (5 now looks once more before it records an answer)

## Round 2

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| plan and work items | major | The sender’s retry rule drops stops once the receiver acknowledges recording them. | 6, sender |
| plan and work items | major | The caller’s general rule for permanent refusals lets a late start refusal settle a task whose stop arrived first. | 6, sender and follower |
| plan and work items | major | The delivery rule sends reports into sessions without the two eligibility checks required by T15. | 6, delivery |
| plan and work items | major | The chaining check can lose evidence that a surviving session was reached when an intermediate session is removed. | 6, no chaining (the server keeps the time of the first task it ever received) |
| plan and work items | major | The restore plan gates plugin routes and loops while leaving the ordering of Pi session recovery unspecified. | 5, restored store (no tool runs before the check) |
| plan and work items | minor | W16 can be built and merged before the link policy that its start and follow-up requests must enforce. | W16 now holds that check itself (L3) |
| plan and work items | major | The caller treats a full-link stop reply as a normal outcome even when it proves the receiver lost a confirmed task. | 6, sender and follower |

Not upheld by the second reader:

- The plan leaves session creation dependent on the offer maker’s permissions after the receiver has accepted the task. (5 now says who makes the session and when the right is asked)
- The persisted confirmation state cannot distinguish an unsent confirmation from one the receiver acted on before the caller's place was removed. (6 now stores that the confirmation is about to be sent)
- An outside write can end a task between the lane's last transcript check and the start of input placement. (5 now says what the next look does)
