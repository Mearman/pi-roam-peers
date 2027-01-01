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

## Round 3

The last finding took two corrections. The first one still let a result arrive between the last look at a session and the record of its end, which the check of the fixes found.

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| plan and work items | major | The caller’s permission check blocks a session from stopping a task it started after the session loses Use. | 3 and 6, asking |
| plan and work items | major | The caller’s restore checks omit a report that contradicts a refusal for good. | 6, sender and follower |
| plan and work items | major | Transcript authorship alone misses a session created by a reached session that never writes to it. | C1 of the design (making a session is not reaching it, writing to it is) and 6, no chaining |
| plan and work items | minor | The receiver’s long-poll rule can return early on a commit that adds no report. | 5, long poll |
| plan and work items | minor | The report request has no defined starting cursor for a caller that has recorded no reports. | 4.4 and 5, long poll |
| plan and work items | major | The receiver can combine an earlier idle observation with a later delivery observation and finish an input while its agent is still working on the result. | 5, lane (three looks) and 6, delivery (an end and a delivery exclude each other) |

Not upheld by the second reader:

- W19 can enable the agents’ start and follow-up tools before W20 supplies the default prohibition on onward work. (the work items now say that nothing is installed by anybody before W29)
- W20 can admit onward work before W18 supplies the delivery that lets the parent input finish. (the same)
- The receiver’s redemption sequence can publish a successful answer before the link key is durable. (4.3 now names the order)
- The plan records the confirmation boundary without using it to decide what happens when the caller’s place is removed during formation. (6 now says what a forming does when its place goes)
- The receiver plan leaves out the durable fact that an expiry has already been reached. (5 now says that an expiry is recorded as met)

## Where it stopped

| Round | 1 | 2 | 3 |
| --- | --- | --- | --- |
| Confirmed major findings | 5 | 6 | 4 |

The number stopped falling, so the review ended here, at a plateau. Every confirmed finding is fixed, and each fix was read by a second model that had not written it. What further rounds would look for is now looked for by building: every work item is reviewed against the design, tested with crashes between its steps, and the simulation runs new orders of events every week.
