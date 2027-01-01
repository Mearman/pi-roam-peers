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

## Round 1

The second reader of the section findings first let one of the false findings shown to it stand, so its verdicts were thrown away. It was told to look for the passage that answers a finding before it decides, given new false findings, and then refused them all.

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| whole document | major | Once the expiry has passed, the receiver has destroyed the key of a revoked or closed link, so a caller not answered by then can never have the revocation or close confirmed, and asks until its administrator ends the asking. | L7, L8 |
| whole document | major | After a restore an administrator can bring a revoked link back without knowing it. | R1, section 11 |
| whole document | major | After the receiver is restored, an input that already ran can run again. | T8, R1, section 11 |
| whole document | minor | A start says whether it was sent before, which makes its repeat differ from its first delivery, and Q4 refuses a repeat with different content. | T11 (a start no longer says it) |
| whole document | minor | Q3 says a repeat changes nothing its first delivery did not change, while T3 needs a repeat to be accepted after a refusal for now. | Q3 |
| whole document | minor | If the answers to the confirming request are lost, the caller drops the link while the receiver keeps it in use. | F6 |
| whole document | minor | The caller's state table lets ended tasks move to Stopping, and no report tells the caller that a task is Working. | section 6.1, T12 |
| whole document | minor | A stop that arrives before the start has no state at the receiver and no answer that takes the caller out of Stopping. | section 6.1, T18 |
| whole document | minor | A follow-up accepted and still held when its task stops or fails has no outcome of its own, although the task's end is still reported. | T4, T12 |
| whole document | minor | T15 applies T8's rule to delivering a report, and T8's way out for an unclear case is to fail the task, which cannot apply to an ended one. | T15 |
| whole document | minor | A stop is confirmed as done while work the task handed on to another server may still run, and nothing tells the caller so. | T19, T20 |
| whole document | minor | Nothing tells the caller that the limits or the expiry changed. | L6 |
| whole document | minor | A caller can make the receiver keep an unlimited number of records without using a task slot. | Q7 |
| whole document | major | What a person at the receiver wrote in a task's session can reach the caller through the answer to a later follow-up. | T16, T21 |
| sections 1 to 3 | major | L4 and L6 do not say whether turning onward delegation off stops tasks already running from handing further work on. | L6, C1 |
| sections 1 to 3 | major | The 365-day maximum on expiry has no defined starting point once an administrator sets a later expiry. | L4, L6 |
| sections 1 to 3 | major | After the offer's maker loses rights in the place, follow-ups to existing tasks are still accepted, apparently with the rights held when each task started. | L3 |
| sections 1 to 3 | minor | L5's rule for unknown task ids, read literally, also covers a start, and does not fit how an early or overflow stop is answered. | L5 |
| sections 1 to 3 | major | L7 requires the list to say whether the caller has had the revoked answer, which the receiver cannot know from having sent it. | L7 |
| sections 1 to 3 | minor | L2 says no message from another server creates a link, yet the caller's redemption message is what creates it on the receiver. | L2 |
| sections 4 and 5 | major | A refused or too-late redemption has no defined terminal outcome, and read literally the caller treats the refusal as "unreachable" and keeps trying. | F5 |
| sections 4 and 5 | major | F6 does not say whether giving up an unconfirmed link asks the receiver to close it. | F6 |
| sections 4 and 5 | major | Q7 does not say what happens to a stop for a task that a full link does hold. | Q7 |
| sections 4 and 5 | major | Q7 does not say whether a full link refuses a new start or follow-up for good or for now. | Q7 |
| sections 4 and 5 | major | A request or answer over the size limit is rejected before it can be authenticated or recorded, so it is retried without end. | Q7 |
| sections 4 and 5 | major | Q6 forbids the caller from ending a link or task on its own, but R1 requires a restored caller to do so. | Q6 |
| sections 4 and 5 | major | Nothing says which protocol version a caller uses when both sides share more than one. | Q8 |
| sections 4 and 5 | minor | Retry timing for the confirmation and for reads is unspecified, because the rule Q6 cites covers neither. | Q6 |
| sections 4 and 5 | minor | The code is said to carry "the expiry", but the default expiry is counted from a moment that has not happened when the code is made. | F7 |
| sections 4 and 5 | minor | F3 says the code is never sent to any server, but the caller's server has to receive it from its administrator. | F3 |
| section 6 | major | "Come to rest" does not say whether an input has ended while the agent's turn is over but a helper, a background job or a handed-on task will wake it again. | T5 |
| section 6 | major | T10 prevents a re-run agent request from duplicating a task, but nothing prevents a re-run follow-up request from becoming a second input that is worked on twice. | T10 |
| section 6 | major | The five input outcomes and the caller's state definitions leave several real cases with no outcome or with the wrong state. | T4 |
| section 6 | major | The count of handed-on tasks not confirmed as ended is given once in the stop's confirmation, and no report ever updates it. | T12, T19 |
| section 6 | major | Helpers and handed-on tasks are only partly covered on a stop and not covered at all when a task fails. | T19 |
| section 6 | major | T21 says a taken-over session is no longer the task, so it is undecided whether the ban on using the receiver's links still applies to it. | T21, C1 |
| section 6 | major | T7 requires every stop to be recorded before it is acted on, while Q7 caps remembered ids and does not say what happens to a stop for a held task on a full link. | Q7 |
| section 6 | minor | T14 counts its five seconds from when a report is recorded, which cannot be met for reports recorded while the servers could not reach each other. | T14 |
| section 6 | minor | T11 forbids resending what the receiver confirmed, although the caller cannot know of a confirmation that was lost. | T11 |
| section 6 | major | T15 only sets an upper bound on delivery, so never putting an answer in front of the agent satisfies it. | T15 |
| section 6 | major | T15 delivers to the agent that started the task, not to a different asker of a follow-up. | T15 |
| sections 7 to 11 | major | R1 and R2 do not end a link that was formed after the restored copy was made, because the restored server does not hold it. | R1 |
| sections 7 to 11 | major | Neither side detects a caller that went back to older records without noticing, although the table and section 11 say the other side does. | R2, section 11 |
| sections 7 to 11 | major | An unnoticed restore of the receiver can bring a revoked link back into use, and neither R2 nor section 11 says so. | section 11 |
| sections 7 to 11 | major | After an unnoticed restore, an input can run twice even though the caller had heard of its acceptance. | section 11 |
| sections 7 to 11 | major | C1 does not say whether a task's own session stays barred after the task ends or a person takes the session over. | C1 |
| sections 7 to 11 | major | Revoking does not end the exposure from a stolen key when the thief uses it to pose as the receiver. | section 11 |
| sections 7 to 11 | major | D3 lets "its administrator" turn on announcing the whole server, but the design defines administrators only for a place or a link. | D3 (an owner decides) |
| sections 7 to 11 | major | V3's list of untrusted text omits failure reasons and refusal words from the other server. | V3, T12 |
| sections 7 to 11 | minor | The section 8 task row disagrees with section 6 on what the caller is shown about a stop. | section 8 |
| sections 7 to 11 | minor | R2 has the receiver end a link as a caller's action. | R2 |
| sections 7 to 11 | minor | The crash row promises the input is placed once, but T8 allows the task to fail instead. | section 10 |
| sections 7 to 11 | minor | The dropped-connection row says a repeat gets the recorded answer, but a refusal for now is not recorded. | section 10 |
| sections 7 to 11 | minor | The unreachable-stop row cites T20 for resending, which is T9's rule. | section 10 |

Not upheld by the second reader:

- With onward delegation off, a task can still pass work on through an existing session at the receiver that has links.
- Whether an Answered task is unfinished, and whether a stop of it does anything, is left open.
- L9 gives no default for whether agents on the caller may use a link, and does not say what "use" covers. (the document now names a default all the same, L9)
- L7 stops "unfinished" tasks, a term the document never defines and that may or may not include Answered tasks.
- The confirmation request "carries nothing else", although Q3 requires every request to be a read or to carry an id.
- Q1 says every answer over a link is authenticated, but Q8 and Q5 describe answers that are not.
- F1 lets "an administrator of the receiver" make an offer, but administrators are defined per place and L2 requires one of the link's place.
- T4 promises that follow-ups are worked on in the caller's order, but nothing lets the receiver know that order or makes the caller hold a later input until an earlier one is confirmed. (the document now says how the order is kept, T4)
- T16 and T21 cover a person writing in the task's session but not another agent on the receiver writing there.
- T13 sends an id mismatch to R2, but R2's receiver rule covers only a report the receiver has not made yet.
- R1 orders ending the links before answering or sending, but not before the server places inputs from its restored records. (R1 now names placing too)
- C1 and C3 do not say whether an allowance of onward delegation, or which hop count, applies to descendant and messaged sessions.
- C3 does not say what count the first server sends, so the longest allowed chain can be three links or four. (C3 now says what the first server sends)
- The reason of a failure reaches the caller as free text with no limit on what it may reveal. (reasons now come from a fixed list, T12)
- D4 does not say how an address filled in from discovery relates to the addresses carried in the offer code.
- V4 does not say whether a revoked or closed link still "exists" for keeping its task list.
- Section 11's key storage rule can be weaker than V5's ban on anything an agent can read.

## Round 2

Read again from the start by fresh reviewers, after the changes of round 1.

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| whole document | minor | The receiver can confirm a link before the caller has a recoverable record of it. | F5 |
| whole document | major | The temporary-refusal path leaves it undefined how the receiver enforces the original content of a request ID. | Q4, T7 |
| whole document | minor | A linked caller can require an unbounded number of stop records for one known task. | Q7, T7 |
| whole document | minor | L6 can make the caller discard the freshest authenticated limits. | L6 |
| whole document | minor | T4 requires inputs to pass through Accepted even when their specified outcome means the receiver never accepted them. | T4 |
| whole document | major | The report polling rule can leave later task events unread indefinitely. | T14 |
| whole document | major | A task can start onward work through an existing session that the completion and stop rules omit. | C1 |
| whole document | minor | F6 leaves the receiver’s handling of a start on an unconfirmed link undefined. | F6 |
| whole document | major | A direct child’s stop confirmation can hide work that is still running another link away. | T19 |
| sections 1 to 3 | major | L9 lets an administrator take use of a link away but does not say what happens to starts and follow-ups already asked for and not yet delivered, and the delivery rules elsewhere still send them. | L9 |
| sections 1 to 3 | major | A link and its administrators are defined through a place, but nothing says what happens to the link when that place is removed on either side. | L10 |
| sections 1 to 3 | major | L3 does not say whether a follow-up held under T4 is checked again when it is placed, or what happens to a task already running when the offer's maker loses the right to start sessions. | L3 |
| sections 1 to 3 | major | L9 can be read as fixing who may use the link at the moment it is formed, or as following the place's membership from then on. | L9 |
| sections 4 and 5 | major | Q8 can strand a link for good when both sides still share a version, because the caller may not act on the only message that tells it the new one. | Q8 |
| sections 4 and 5 | minor | The document does not decide whether the refusal of a redemption (expired, withdrawn or used offer) proves the code, or what the caller does when it gets one. | F5 |
| sections 4 and 5 | major | A replayed or late request can make the receiver record that the caller was told of a revocation when it was not, although Q3 says a replay does nothing beyond what the caller asked for once. | L7 |
| sections 4 and 5 | major | Nothing says whether a forming survives a caller restart after the redemption is sent, so "A lost answer is harmless" does not hold when the answer is lost to a crash. | F5 |
| section 6 | major | T19 does not say whether stopping a resting task also stops tasks that earlier, finished inputs handed on and that are still Answered. | T19 |
| section 6 | minor | T7 says only a full link answers without a record, which T3 and Q7 contradict. | T7 |
| section 6 | minor | T12's list of report kinds has lost the separator that makes "stopped" a kind of its own. | T12 |
| sections 7 to 11 | major | Section 11 tells an administrator to end the links before putting a machine back, but when that is done on the machine being restored, the restore can erase it. | section 11 |
| sections 7 to 11 | major | C3 counts links only for tasks, so a follow-up from a deeply chained session into a shallower task resets the depth, and honest servers can loop without end. | L9 (an agent follows up only what its session started) |
| sections 7 to 11 | major | C1 does not settle whether a task's session that gets a message from another task's session is barred, because "another origin" is never defined. | C1 |
| sections 7 to 11 | major | C1 to C3 do not say whether onward delegation still applies to a session once its link has expired, been revoked or been taken off the list. | C1, C3 |
| sections 7 to 11 | major | R2 can only detect a receiver that went back, and nothing says what a caller that went back does with reports about tasks it no longer has. | R2 |
| sections 7 to 11 | major | R1 says every link is ended before anything is sent, but ending an outgoing link "as if closed by its administrator" consists of sending a close and waiting for the answer. | R1 |
| sections 7 to 11 | minor | When the receiver is the one that finds a report missing under R2, neither side is told why the link ended. | R2 |
| sections 7 to 11 | major | R1 applies only to a server that "finds" it was restored, and never says which kinds of restore it must be able to find. | R1 |

Not upheld by the second reader:

- L5 promises isolation from other sessions that the delegated agent’s ordinary permissions can cross. (L5 now says so itself)
- The restart instructions can resend a start that the caller already gave up when a stop was requested. (the table row now names the stop, section 10)
- A detected caller restore can leave a forgotten link and its work active at the receiver without any signal that the restore happened. (R1 now says what each side sees)
- D4 leaves it unclear whether selecting a discovery result changes an existing link’s routes. (D4 now says so itself)
- C1 prohibits the onward delegation that C3 and L4 allow a receiver administrator to grant. (C1 now names the exception)
- L4 and L6 give incompatible rules for lowering the concurrency limit below current usage. (T3 now decides alone, L4)
- Q7 exempts requests at capacity from records that T7 and L5 require. (T7 now names the exceptions)
- Stopping a task can discard the only way to recover an input’s permanent refusal. (Dropped is now defined by the reports, T4, T22)
- Removing a revoked link before the caller reconnects defeats the failure table’s promised revocation notice. (L7 and the row now name the condition)
- L4's definition of "Tasks at once" and T3's refusal rule give different results for a follow-up to a Working task after the limit has been lowered. (L4 now leaves it to T3)
- The definition of Dropped gives the outcome "not worked on" to an input that the receiver may already have worked on and answered. (the outcome now comes from the reports alone, T4, T22)
- Nothing obliges the caller to fetch outstanding reports once it has learnt that its last task has ended, so an answer can be lost. (a stop no longer tells the end itself, T22)
- When a person takes over a task's session by writing in it, the design does not say whether the running work, helpers and handed-on tasks are ended or carry on. (T21 now says it)
- It is not decided whether a handed-on task that becomes Lost counts as "confirmed as ended". (T19 now says what becomes of the number)
- T3 and the L4 row it relies on differ on a follow-up to a Working task after the limit has been lowered. (L4 now leaves it to T3)
- T4 gives a follow-up's placement time in terms of the agent, while T5 says an input can still be running after the agent has finished. (T4 now names the end of the input)
- The receiver has no state or stated answer for a stop of a task whose start it has already refused for good. (T22 now names the case)
- C1's bar on using links at all also takes away a barred session's ability to stop work it had already handed over, while its last sentence suggests only hand-overs are checked. (C1 now allows stopping)
- Section 8 shows the receiver a link name given by its administrator, but no requirement lets an administrator give one. (F1 now names it)

## Round 3

Most findings were now about rules meeting in a corner. Two rules were replaced by simpler ones because several findings had the same root: a link keeps one protocol version and only moves up (Q8), and one definition says which sessions a task has reached (C1).

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| whole document | major | The parent’s final stop report has no defined outcome when a grandchild’s stop can never be confirmed. | T19 |
| whole document | major | The receiver cannot determine whether an expired incoming link still permits onward delegation by a running task. | C3 |
| whole document | minor | A recorded input can become impossible to retry when the remaining common version has a smaller size limit. | Q7 |
| whole document | minor | The five-second report guarantee also applies when a receiver crash prevents delivery. | T14 |
| whole document | major | The design leaves caller-side access to stored task inputs and answers unspecified. | L9 |
| sections 1 to 3 | major | Nothing says what happens to an unredeemed offer, or to a forming that has no link yet, when its place is removed. | L10 |
| sections 1 to 3 | minor | L5 says no request over a link changes any other session or link of the receiver, but T19 requires a stop to do both. | L5 |
| sections 4 and 5 | major | Q8 has a redemption with no authenticated answer sent again in another protocol version, but F5 protects only "the same redemption", and nothing says whether the re-versioned one is the same. | Q8 (one version per link) |
| sections 4 and 5 | major | Q7 says how a caller with several versions fits the smallest limit, but not which version's limit the receiver uses when it cuts an answer and records a report. | Q7, Q8 |
| sections 4 and 5 | major | An unauthenticated unknown-version answer can push the caller onto an older version even when authenticated information says the receiver speaks a newer one. | Q8 (never back to a lower one) |
| sections 4 and 5 | major | Nothing says whether what is sent while forming a link is hidden from the carrier. | F3 |
| section 6 | major | If the outcome of a handed-on task cannot be delivered under T15, T5's condition for ending the input can never be met, and no rule says what happens to the input or the task. | T5 |
| section 6 | major | A task can end with no report of its end, and then a follow-up queued behind the start has no defined outcome, although T4 promises every input exactly one. | T4 |
| section 6 | minor | "Confirmed", said of a stop, means both "the receiver has recorded it" and "the task has ended there", so T18's ordering cannot be tested. | T18 |
| section 6 | major | T14 never requires a report request to stay open until there is something to report, so a slow poll complies while "Soon" delivers up to a minute late or worse. | T14 |
| sections 7 to 11 | major | C1 does not say whether its message taint is transitive, so a third session along a relay may or may not be barred. | C1 (one definition) |
| sections 7 to 11 | major | C1 does not say whether a session created by a message-tainted session that is not a task session is barred. | C1 |
| sections 7 to 11 | major | Section 11's first remedy for a machine put back whole, ending its links on the other servers first, does not stop a put-back receiver from running an input again. | section 11, R1 |
| sections 7 to 11 | major | C1 does not say whether a message sent before the sender was barred also bars its recipient. | C1 |
| sections 7 to 11 | minor | The failure table says a start arriving after a stop is "refused", which T18 does not say and which implies a different final state. | section 10 |
| sections 7 to 11 | major | When the caller detects that records are old under R2, nothing tells the receiver's people, even when the receiver is the server that went back. | R2 |
| sections 7 to 11 | minor | R2 requires people to be told "which other links to look at" without saying which links those are. | R2 |

Not upheld by the second reader:

- A stop for a start refused at capacity has two prescribed outcomes. (T22 now says "on record")
- Asking for a stop can hide a permanent follow-up refusal and make the caller report a different outcome. (T4 now says so itself)
- The design gives conflicting answers about whether an agent can stop its own delegated task after an administrator withdraws its link access. (C1 now leaves the rest to L9)
- It is unclear whether starts and follow-ups refused for good count towards the 10,000 a link holds. (Q7 now says "records of")

## Round 4

The second reader of the whole document first let one of the false findings shown to it stand. Its verdicts were thrown away, its instructions were made stricter, and with new false findings it refused them all. Nothing on the whole document was major any more. The rest was in the sections.

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| whole document | minor | T14's five-second delivery guarantee includes cases where the required retry wait can exceed five seconds. | T14 |
| whole document | minor | A stop on a full link can end a task without assigning an outcome to a start that was sent and never arrived. | T4 |
| sections 1 to 3 | major | L9 does not say unambiguously whether "at the time" means when the link is formed or when it is used. | L9 |
| sections 4 and 5 | major | F6 makes the confirming request and its answer part of forming the link, so F3 requires them to use the code's key and be covered by the code proof, while Q1 requires the link's key and the proof is already complete by then. | F3 |
| section 6 | major | When a task fails because the receiver cannot tell whether an input was placed, no input outcome truthfully fits, and the document does not say which one the end report gives it. | T4 ("cut short" now covers what nobody can tell) |
| section 6 | minor | T19 does not say whether its two counts number the directly handed-on tasks or everything left open further down. | T19 |
| section 6 | major | A start that was sent but never arrived, then stopped on a full link, matches no row of the T4 outcome table. | T4 |
| sections 7 to 11 | major | C1 and C3 do not say whether a start or follow-up asked for while allowed, but not yet confirmed, may still be delivered once the session has become barred. | C1 |
| sections 7 to 11 | major | R2 has the caller end the link when the receiver lacks something it had confirmed, but the caller has no way to learn that a confirmed follow-up is missing. | R2 |
| sections 7 to 11 | major | R2 does not say which people are shown the server's other links. | R2 |

Not upheld by the second reader:

- Lowering the concurrency limit can leave the link in a state that L4 forbids. (L4 now leaves it to T3)
- A terminal task report can settle a follow-up as Dropped while T9 still requires the caller to deliver it. (T9 now ends with the outcome too)
- T21 can change a previously Failed task to Stopped. (T21 now speaks of a task that has not ended)
- Revocation leaves the caller polling for a final onward-work report that the receiver can no longer send. (T14 now says when asking ends)
- A disclosed offer code can still be accepted as proof of the intended receiver while the caller is retrying redemption. (the code now carries a key of the receiver's, so a leaked code no longer lets anybody answer in its place, F3)
- Revocation can make an answer permanently unreadable after an ordinary task stop. (T14 now says that what was not read stays at the receiver)
- During an unconfirmed caller-initiated close, the caller is both required to poll for reports and barred from doing so. (L8 and T14 now say it)
- If the caller's place is removed after the receiver has received the confirming request but before the caller has its answer, L10 has the caller stop asking and the receiver keeps a confirmed, live link that nothing closes. (L10 now has a caller that sent a confirmation close the link)
- Q7 does not say whether "the limits of a link" that may grow with the version are only the size limits or also the 10,000-record cap, although its full-link refusals are safe only if that cap never changes. (Q7 and Q8 now name them apart)
- T21 covers another session's agent only when it writes, so an agent that stops, archives or removes a task's session leaves the task's state undecided. (T21 now covers agents as well)
- Nothing says how the receiver answers a follow-up for a task it holds that has already Failed or Stopped. (T22 now says it)
- T22 says the caller learns how a task ended from reports alone, but Refused and Lost are ends that no report carries. (T22 now names Failed and Stopped only)
- The failure table says the other side ends the link, but under two of R2's three triggers the side that went back ends it itself. (the row now says it)

## Round 5

Several findings came from two readers at once: the 30 days that end an unanswered closing were missing from Q6. The check of the fixes found one more rule to settle, which the code also had wrong: what the caller makes of the refusal of a start that was overtaken by its own stop (T18).

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| whole document | minor | Q6 forbids the automatic closure that L8 and L10 require after a caller’s place is removed. | Q6 now names the 30 days of L10 |
| whole document | major | An allowed delegation chain can wait indefinitely for a task slot it already holds. | T3 (work that has crossed more than one link is refused for good at the limit) |
| sections 1 to 3 | major | L8 lets a 30-day lapse end the closing and mark tasks Lost, but Q6's list of grounds for recording an end leaves this out and says the caller never gives a link up by itself. | Q6 |
| sections 1 to 3 | major | L10's "on no list" and "each side keeps for 30 days" do not say whether they also apply to the side whose place still exists, or when the 30 days start. | L10 |
| sections 1 to 3 | minor | L5 says no request changes anything on the receiver except the link's tasks and what they set off, but confirming and closing change the link itself. | L5 |
| sections 4 and 5 | major | Q6 says the caller never gives a link up by itself and lists what lets it record an end, but L8 and L10 have the caller stop asking after 30 days and mark the tasks Lost. | Q6, L10 |
| sections 4 and 5 | major | Q8 gives a necessary condition for a link to move to a higher version but never says that it must move. | Q8 (it moves as soon as it can) |
| section 6 | major | A follow-up whose confirmation is lost but whose outcome arrives by report is never confirmed, so no later follow-up on that task can ever be sent. | T4 |
| section 6 | major | T15 delivers news of handed-on work to the agent that asked even when that agent's task has been stopped or is resting, which starts new work that no task state or stop covers. | T15 (for helpers as well) |
| section 6 | major | Nothing says what the receiver answers or records when a start arrives after the stop for the same task has been recorded. | T18, T22 |
| section 6 | minor | T5 waits for "the agent" to be told the outcome of handed-on work, although a helper may have handed it on and T15 tells only whoever asked. | T5 |
| section 6 | minor | T14's last sentence no longer follows the sentence about reports that it refers to. | T14 |
| section 6 | minor | T19 says "Both numbers" before it has introduced either number. | T19 |
| sections 7 to 11 | major | R1 does not say that a restored server must not resume its restored task sessions before it has stopped them, so work that already ran can run again. | R1 |
| sections 7 to 11 | major | V4 keeps a link's task record until an administrator takes the link off the list, but L10 takes a link whose place is removed off every list with no administrator doing so. | V4 |
| sections 7 to 11 | minor | "No outcome depends on the caller's" clock is false for the caller's own time limits, which end a forming and make tasks Lost. | the row now says what each clock measures |
| sections 7 to 11 | major | V5 protects codes and keys but not the offer's secret, on which the protection against impersonating the receiver rests. | V5 |

Not upheld by the second reader:

- L6 leaves open whether a start or follow-up submitted during expiry may take effect after an extension. (L6 now says that such a refusal is for good)
- A receiver can lose the ability to authenticate revocation while L7 still requires it to do so. (L7 now says for how long the key is of use)
- The design leaves open whether a requester who loses access to a place can still receive a task’s answer. (T15 now says what an asker who lost the place is not told)
- T14’s delivery deadline omits the later requests needed when reports exceed one page. (T14 now speaks of the first page)
- A receiver’s answer reaches a caller agent without a defined boundary on how it can direct that agent’s existing permissions.
- The design leaves admission after a backwards receiver clock correction undefined. (L6 now says that an expiry once met stays met)
- R2 leaves it unclear whether place administrators receive a server-wide list of links. (R2 now says who gets the list)
- T19 does not say whether the second, "how many are left" report is sent when the first count is zero or nothing was handed on. (T19 now says when there is a second number)
- The row "The caller is off for days" says the receiver keeps reports "until the link is removed", which does not match how long T13 and V4 keep them. (the row now refers to V4)

## Round 6

Confirmed:

| Read | Weight | Finding | Changed |
| --- | --- | --- | --- |
| whole document | major | A handed-on task can appear idle while the receiver is working on a follow-up, allowing the parent input to be reported as answered too soon. | T5 |
| whole document | minor | The design never says that a page can hold the largest end report, so a version with smaller pages cannot meet both T12 and Q7. | Q7 |
| whole document | major | A second crash can leave a detected restore only partly handled, with the remaining old links eligible to resume. | R1 (one step for all links) |
| sections 1 to 3 | major | The design never says whether a follow-up sent while the Follow-ups limit is off is refused for now or refused for good. | L4 |
| sections 1 to 3 | major | L9 says use of a link is all or nothing, then states who may follow up and stop without tying that to the right to use it, and C1 separately allows stop alone. | L9 |
| section 6 | major | A follow-up to an Answered handed-on task does not count as work at work until the far receiver confirms it, so the parent input can end first and the follow-up's answer is never given to the agent. | T5 |
| section 6 | major | The longest time a receiver holds a report request open has no bound. | T14 |
| sections 7 to 11 | major | R1 does not say whether the mark is renewed before or after the record it describes is made durable. | R1 |
| sections 7 to 11 | minor | The "caller is off for days" row cites V4 for how long reports are kept, but V4 says nothing about reports. | V4 |
| sections 7 to 11 | major | The revocation row makes the revoked answer depend on the link still being listed, which is false for a link ended because its place was removed. | the row now names L7 and L10 |

Not upheld by the second reader:

- A retry of an accepted start can require both a confirmation and a permanent refusal. (L6 and T18 now speak of what has no record)
- An unknown-task follow-up has no defined retry or terminal outcome. (L5 now says what the caller makes of it)
- An accepted follow-up can have a permanently refused predecessor with no defined way past it. (T4 now says "every input that it accepted")
- The design does not define when a confirmation survives a caller restart. (T11 now says "recorded")
- The answer-reporting rule and the task state rule disagree when a helper writes to the task session. (T16 now leaves it to T21)
- A link upgrade has no rule for older-version requests still in flight. (Q8 now says in which version an answer goes)
- The fixed list of failure reasons visible to the caller is unspecified. (T12 now lists the four)
- After a crash during confirmation, the caller may be unable to tell whether removing its place requires closing the receiver’s link. (F5 and L10 now name a record of its own for it)
- Dropping a protocol version can strand running work on an old link after the caller forms a replacement. (Q8 now ends such a link)
- L8 cites L10's 30 days as ending the asking, but those days start at a place's removal and an ordinary link removal has no such start. (L8 now says which removal)
- Q6 says its listed cases are the only ones in which the caller stops asking by itself, but F5 and L10 add others. (Q6 now leaves forming to F5 and L10)

## Where it stopped

| Round | 1 | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| Confirmed major findings | 32 | 19 | 16 | 7 | 11 | 8 |

The number stopped falling after round 4, so the review ended here. This is a plateau and not a clean round: another one would most likely find a few more corners where two rules meet. Every confirmed finding is fixed, and each fix was read by a second model that had not written it. What further rounds of reading would look for is looked for by running things instead: the simulation of both sides' rules, which found two faults that five rounds had missed, the end-to-end tests with two servers, and the security review of the code.
