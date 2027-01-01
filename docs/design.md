# Linking servers: design

What a link between two agent servers must do and guarantee. It names no language, transport, library or host API, so it stays true if any of them changes. How it is built is in [plan.md](plan.md); why each choice was made is in [decisions.md](decisions.md).

Each requirement has an id. A test, an issue or a decision cites the id.

## 1. Purpose and terms

A person runs agents on more than one server: a laptop, a workstation, a machine in a rack. A link lets an agent or a person on one server hand a piece of work to another server, follow it, and stop it, without giving away the rest of that other server.

| Term | Meaning |
| --- | --- |
| Server | One running installation with its own people, places, sessions, agents and stored data. |
| Place | A part of a server that holds sessions and the settings that apply to them (a project, for example). |
| Session | One agent's conversation and the work it does, which survives a restart of its server. |
| Caller | The server that hands work over. |
| Receiver | The server that runs the work. |
| Link | One caller's permission to hand work to one place of one receiver. Each side keeps its own record of it. |
| Offer | The receiver's one-time invitation to form a link. |
| Offer code | The text that carries an offer from a person at the receiver to a person at the caller. It is a secret. |
| Task | One piece of work handed over a link. It runs in one session of its own on the receiver. |
| Input | A text the caller puts in front of a task's agent: the first one starts the task, later ones are follow-ups. |
| Report | One numbered fact the receiver records about a task for the caller, such as an answer or an end. |
| Administrator | A person who may decide who uses a place and how. An administrator of a link, on either side, is one of the place the link belongs to there. |
| Owner | A person who may decide about a whole server, and may do there what an administrator of any of its places may. |

## 2. Scope

In scope: forming, limiting, expiring and ending links; handing over tasks and follow-ups; reports back; stopping; recovery from restarts and lost connections; what each side shows; finding candidate servers nearby.

Out of scope, each with the reason:

- Sharing files, shells or credentials between servers. The task's agent uses what its own place on the receiver gives it.
- Showing the caller a session's transcript. Answers are enough to use the result, and a transcript can hold what the receiver's people never meant to send.
- Moving a session from one server to another.
- Passing a receiver's approval questions to the caller. The people at the receiver answer them there.
- Keeping a link alive when one of its servers is restored from a backup. The two sides then remember different things, so the link ends and is formed again (R1).

## 3. Links

- **L1 One way.** A link lets the caller hand work to the receiver and gives the receiver nothing on the caller beyond answering the caller's requests. Work in both directions takes two links, each formed by its own receiver's administrator.
- **L2 Made by the receiver.** A link starts with an offer that an administrator of a place on the receiver makes for that place. Without such an offer no message from another server creates a link, and none ever widens or extends one.
- **L3 Bound to a place.** Every task of a link runs in the link's place. A task has the tools, machines, models and instructions that the place gives to a session started there by the person who made the offer, limited by L4. A later change of the place reaches the task as it reaches any other session there. The receiver checks at every start and every follow-up that this person may still start sessions in the place, and refuses it for good if not. What it accepted before that goes on with what it has, whatever becomes of this person meanwhile.
- **L4 Limited.** An offer states what the link allows, and the receiver checks it on every request:

  | Limit | Meaning | Default |
  | --- | --- | --- |
  | Follow-ups | Whether the caller may send further inputs to its tasks | Allowed |
  | Tasks at once | How many tasks of this link may be Accepted or Working (section 6.1) before more is refused (T3) | 3 |
  | Onward delegation | Whether a task's agents may hand work over the receiver's own links (section 7) | Not allowed |
  | Expiry | When the link stops accepting new work | 30 days after the redemption of the offer |

  Starting a task, reading its reports and stopping it are always part of a link.
- **L5 Only its own tasks.** A caller's ids mean something only within its own link. No request over a link lists, reads or changes anything of the receiver but the link itself (confirming, closing), its own tasks and what they set off (T19). What a task's agent can reach there is set by L3 and is the receiver's choice of place, not part of what the link offers. A follow-up for a task its link does not hold is answered that the task is not known. A stop for one is recorded all the same (T18), unless the link is full (Q7). A follow-up for a task that has ended is refused for good.
- **L6 Expiry.** After its expiry a link refuses every start and follow-up for good. An expiry that was once met stays met when a clock is set back, until an administrator changes it. Reading reports and stopping still work, so work already handed over can be followed and ended. An administrator of the link at the receiver may change the expiry, also after it has passed, and the limits in L4. An expiry is never set more than 365 days ahead of the moment it is set. A change applies to every request and every hand-over (section 7) from then on. Every answer over a link carries its limits and expiry as they are then, which is how the caller learns of a change. Each change of them has a number that grows, which the answer carries too, and the caller keeps the terms with the highest number. Tightening does not end tasks already running.
- **L7 Ended by the receiver.** An administrator of the link at the receiver can revoke it at any time, whether or not the caller is reachable. From that moment every request over it, including reading and stopping, gets one answer, that the link was revoked, and every task of it that has not ended is stopped. The receiver keeps the key for that answer alone, also past the expiry, until an administrator takes the ended link off the list and as long as it speaks the link's version (Q8). The list says whether that answer has been sent to the caller since. Whether it arrived the receiver cannot know. A caller that asks only after that finds the receiver out of reach. A revoked link never works again.
- **L8 Ended by the caller.** An administrator of the link at the caller can remove it. The caller first asks the receiver to close it, which does on the receiver what revoking does. If the receiver cannot be reached, the caller keeps asking, shows that the closing is not confirmed and that tasks may still run there, and uses the link for nothing else meanwhile, reading reports included. Only an administrator, or the 30 days of L10, ends the asking before it is answered. Its tasks that have not ended are Lost when the asking ends.
- **L9 Who may use it on the caller.** A link belongs to a place on the caller. Using it means starting tasks, following up and stopping, all three or none. Once a link is formed, whoever may work in that place when they ask, person or agent, may use it. The place's administrators can take that from agents, from people, or from single ones of them, for what is asked from then on. What was asked before is still delivered. Whoever may see the place, person or agent, may read the link's tasks with their inputs and answers, also without the right to use it. At the receiver the link and its list of tasks are for its administrators, and a task's session is seen as any other in its place. An agent follows up and stops only the tasks that its own session started. A person may do so for any task of the link, and an administrator can stop any of them.
- **L10 A place that goes.** When a link's place is removed, the link ends: at the receiver as if revoked (L7), at the caller as if its administrator had removed it (L8). An offer that was not used yet is withdrawn with its place, and so is one being used: a caller whose place goes before it sent a confirmation stops asking, and the receiver ends what was never confirmed (F6). Once a confirmation was sent, the link may be in use at the receiver, and the caller closes it (L8). A link whose place is gone is on no list of that side. That side keeps for 30 days after the removal what it needs to tell the other and to go on with a closing, and then forgets it with its record of tasks. The other side is not affected by that.

## 4. Forming a link

- **F1 Two people, one code.** An administrator of a place on the receiver names a new link and makes an offer for it and gives its code, by a route they already trust, to an administrator of the place on the caller that the link will belong to. The two can be the same person.
- **F2 One use, short life.** An offer is used once, by the first redemption that proves the code, lasts ten minutes from its making, and can be withdrawn before it is used. Its code holds at least 128 random bits. Making an offer shows the code once; it cannot be shown again.
- **F3 The code stays off the wire.** The redemption and its answer are encrypted with keys that need the code, so a carrier learns no more than Q1 allows. Only the refusal of a redemption is not, and it says nothing (F5). The code is never sent from one server towards another, in whole or in a form from which it can be recovered. The caller proves that it knows the code. The receiver proves that and more: that it holds a secret made with the offer, which the code only lets the caller check and which never leaves the receiver. So somebody who learns the code cannot answer in the receiver's place, whenever they learn it. Each proof covers the whole message that carries it. The confirmation that follows is a request over the link like any other (Q1). So a server that answers at the wrong address, or a relay in between, learns nothing it can use, cannot take the place of either side and cannot change what either is told.
- **F4 Fresh key.** Forming a link gives both sides a new key known to them alone. Somebody who recorded the whole exchange and learns the code later still cannot compute the key.
- **F5 A lost answer is harmless.** If the answer to the caller's redemption is lost, the same redemption sent again gets the same answer until the link is confirmed or ended (F6), even after the offer's ten minutes. A different redemption of a used offer is refused. At most one link comes out of an offer. The caller records the redemption before it first sends it, and goes on with it after a restart. Each side records the link and its key before it sends anything that depends on them: the receiver before it answers the redemption, the caller before it confirms (F6). The caller sends the redemption again until it gets an answer that proves the receiver (F3), for at most twenty minutes after the code was entered. A refusal of a redemption cannot be authenticated, so it counts as no answer (Q6). After the twenty minutes the forming has failed, and the caller says that no answer came and that the code may have been used, withdrawn or too old. By then the receiver holds no link from it, or one that F6 ends.
- **F6 Confirmed by use.** The caller's first request over the new link confirms it, carries nothing else, and is sent as part of forming the link. Until it is answered the caller uses the link for nothing. The receiver shows the link as waiting until that request comes, refuses every other request over it but closing, and ends a link not confirmed within ten minutes of its redemption as it ends a revoked one (L7). The caller repeats the request until it is told that the link is in use or ended, and shows meanwhile that the forming is not finished. Its administrator may close it meanwhile (L8).
- **F7 Terms shown first.** The code carries the receiver's name for itself, its addresses, the limits and the number of days the link will last. The caller's administrator sees them, and can decline, before anything is sent. The receiver's administrator sees the name the caller gives itself, marked as the caller's own claim.

## 5. Requests

- **Q1 Protected end to end.** Every request and answer over a link is encrypted and authenticated between the two servers with the link's key, whatever carries it. The only answers that are not are the one to a stranger (Q5) and the one to an unknown version (Q8). A carrier that reads everything learns the sizes, the timing, the addresses, the protocol version and which link is in use, and nothing else. A message altered, made for another link, for the other direction, or for another request is refused.
- **Q2 Independent of the route.** A link names one or more addresses for its receiver. Any address allowed by Q9 that leads to the same receiver serves the link, and the caller's administrator may change them without forming a new link. An address is never evidence of identity. The key is.
- **Q3 Safe to repeat.** Every request is a read, or carries an id chosen by the caller, or asks for something that can happen only once (confirming or closing its link, stopping a task). So each takes effect at most once, however often it is delivered. No request undoes another. So a request delayed, repeated or replayed by anyone, at any time, does nothing beyond what the caller asked for once. A start or a follow-up refused for now has had no effect yet, so a later delivery of it may still be accepted (T3).
- **Q4 Same id, same content.** A repeat of a recorded id with different content is refused and changes nothing. A request refused for now left no record and had no effect, so whatever comes next under its id counts as the first.
- **Q5 Refusals are uniform to strangers.** Somebody without a valid key gets the same answer whether or not the link, task or offer they name exists. Somebody with a valid key is told why in words.
- **Q6 Only the receiver's word ends anything.** The caller records an end of a task or a link only on an answer it has authenticated, when its own administrator gives the link up, when the 30 days of L10 are over, or when R1 or R2 applies. Giving a link up means to stop asking, and makes every task of it that has not ended Lost. In no other case does the caller stop asking by itself. An answer that is not authenticated, such as a stranger's refusal or an error from a carrier, counts as no answer: the caller shows that the receiver cannot be reached and keeps trying, for every kind of request at the intervals of T9.
- **Q7 Bounded.** The sizes of a text, a message and a page of reports are limited by the protocol version, so both sides know them. Neither sends more, and each refuses more unread. These sizes are those of the version the link uses, and a later version never has a smaller one. An input that is too long is refused on the caller when it is asked for, before it is recorded. The work the receiver does for a message it has not authenticated does not grow with the number of its links or tasks. In every version a link holds records of at most 10,000 starts and follow-ups, accepted or refused for good, and stops for tasks it does not know. Once it is full it refuses a new start or follow-up for good, which needs no record because the answer never changes, and answers a stop for an unknown task as done, because that task can no longer start. A stop of a task it holds is always recorded, and a task has one stop: a further one is answered from that record and adds none.
- **Q8 Versions.** Each message names its protocol version. The code and every authenticated answer name the versions the receiver speaks. A link is formed in the highest version that both sides speak. It moves to a higher one as soon as an authenticated answer names one that the caller speaks too, never otherwise, and never back to a lower one, so no carrier can choose a weaker version. A server answers a version it does not speak by naming those it does. That answer cannot be authenticated, so the caller only shows it as a hint to whoever looks at the link. A server that stops speaking a version that one of its links uses makes that link useless, and it has to be formed again.
- **Q9 No wandering.** The caller sends requests only to the addresses its administrator accepted, does not follow redirections, and refuses an address whose connection is not itself encrypted and checked against the address's name, whatever network it runs over, unless it is the same machine.

## 6. Tasks

### 6.1 States

A task has one state on each side. The receiver's is the truth; the caller's says what the caller knows.

| Receiver's state | Meaning | Next |
| --- | --- | --- |
| Accepted | Recorded, its session or first input not yet in place | Working, Failed, Stopped |
| Working | An input is being worked on or waits its turn | Answered, Failed, Stopped |
| Answered | No input is being worked on or waits its turn, and the task rests | Working (a follow-up), Failed, Stopped |
| Failed | The task cannot go on | none |
| Stopped | Ended by the caller or at the receiver, also before it started | none |

| Caller's state | Meaning | Next |
| --- | --- | --- |
| Waiting | Recorded, not yet confirmed by the receiver | any other |
| Running | Confirmed, and an input is accepted and has no outcome yet (T4) | Answered, Stopping, Failed, Stopped, Lost |
| Answered | Every accepted input has its outcome | Running, Stopping, Failed, Stopped, Lost |
| Stopping | A stop is asked for and not yet confirmed | Failed, Stopped, Refused, Lost |
| Failed, Stopped | As the receiver reported | none |
| Refused | The receiver refused the start for good, so nothing ran | none |
| Lost | How the task ended cannot be known any more, because its link ended first | none |

A task has ended when it is Failed, Stopped, Refused or Lost. An Answered task has not ended.

- **T1 One session per task.** Each task runs in a new session made for it, which no other task shares. Its name and its first input say which link it came through and that the text came from another server.
- **T2 Ends are final.** Failed, Stopped, Refused and Lost never change. Work that should go on after an end is a new task.
- **T3 Tasks at once.** Accepted and Working tasks count towards the limit in L4. A start over the limit, and a follow-up that would make an Answered task count again, is refused for now. A refusal for now is not recorded against the id, and the caller tries again (T9). Work that was handed on, which has crossed more than one link, is refused for good instead, because what holds the place may itself be waiting for it. The agent that asked is told and can ask again.
- **T4 Inputs and their outcomes.** The receiver holds a follow-up until the input before it has ended (T5), then places it. Inputs of one task are worked on one at a time, in the order the caller gave them. For that the caller sends an input only when the receiver has confirmed the one before it or refused it for good, or its outcome is known. On the caller each input is waiting, then accepted unless it gets its outcome before that, and has one outcome in the end, the first that the caller records, which whoever asked for it is told:

  | Outcome | Meaning |
  | --- | --- |
  | Answered | It ended with an answer, or with no reply (T5) |
  | Refused | The receiver refused it for good. A refused follow-up leaves its task as it is |
  | Cut short | Its task ended while it was being worked on, or when nobody could tell any more whether it had been (T8). Whoever asked is told that it may have run |
  | Dropped | It was never worked on and its task has ended: the report of the end names it, or the caller has every report up to that end and none names it. This is also the outcome when the receiver refused it and the refusal never arrived, and of whatever else the receiver had not confirmed when a start is refused for good or a stop is answered with the outcome itself (T22) |
  | Lost | Its task is Lost, and the input had no other outcome before |
- **T5 End of an input.** An input ends when nothing it set off is at work any more: not the session's agent, not a helper (a session made by the agents of that session, or by those of a helper), and not a task that any of them handed on over the receiver's own links (section 7), whose outcome, whatever it is, whoever handed it on has then been told and has worked on too, or can no longer be told (T15). A task handed on is at work while it is Waiting, Running or Stopping for the side that handed it on. An Answered one is not. A task that is Lost counts as no longer at work here, because nothing more can come from it. It ends with an answer, which is the agent's last message of that work, or with the fact that the agent wrote no reply. Work that ends in an error the session does not recover from by itself ends the task as Failed.

### 6.2 Once, never twice

- **T6 Written before sent.** The caller records every start and follow-up with its id, and every stop with its task's, before the first attempt to send it. After a restart it goes on from the record.
- **T7 Written before done.** Before it acts, the receiver records the id and content of every start and follow-up it accepts or refuses for good, and that a task is stopped. It answers a repeat from the record, so a request once refused is not accepted later because a limit was loosened. It keeps these records for as long as the link exists. What leaves no record is a refusal for now (T3), a further stop of the same task, a follow-up for a task its link does not hold (L5), and, on a full link, a request about a task or an input it does not hold (Q7).
- **T8 At most once.** An input is placed in front of an agent at most once, whatever crashes, repeats, restarts or losses happen on either side or between, as long as neither server's records are put back to an older state without its noticing (section 11). When the receiver does not know after a crash whether an input was placed, it finds out from the session before it acts again. If the session cannot tell, the task ends as Failed with that reason.
- **T9 Until it is known.** The caller keeps trying to deliver a start, follow-up or stop until the receiver confirms it or refuses it for good, its outcome is known from the reports (T4), or the link ends. Attempts grow further apart, up to one minute, and up to one hour once the receiver has given no authenticated answer for a day. A start or follow-up is also given up as soon as a stop of its task is asked for. The stop itself is still delivered, and sent again at growing intervals until the end of the task is known, even when the receiver has said that it recorded it. So a receiver that lost the record gets it again. What is not confirmed is never shown as done.
- **T10 A repeated ask is one ask.** An agent's request to hand work over, to follow up or to stop that is run again after a restart of the caller gives the same task, the same follow-up or the same stop, not another one.
- **T11 Not sent again after confirmation.** The caller never sends a start or a follow-up again once it has had the receiver's confirmation of it. A receiver that does not know what it confirmed has gone back to older records, and R2 applies.

How a session recovers from a crash in the middle of a step is the receiver's own affair, the same for a task as for its other sessions. It may ask its model again, and a step whose outcome was not recorded may run again under that server's rules. The link adds no repetition to that and cannot remove it (section 11).

### 6.3 Reports

- **T12 Numbered.** The receiver keeps, per link, a numbered list of reports: a task was accepted, an input ended (with its answer, or that there was no reply), a task failed (with a reason from a fixed list, which names no folder, model or other detail of the receiver), a task was stopped (by the caller or at the receiver), or what became of the work that an ended task had handed on (T19). A report of a task's end names the inputs cut short and dropped with it. A report is recorded together with the change it tells, and has an id of its own besides its number.
- **T13 Followed from where it stopped.** The caller records each report together with its number and id, and asks for the ones after the last it has, naming both. After a restart or a lost connection on either side it goes on from there, so no report is missed and none counts twice for as long as the link lasts. What was not read when it ends stays at the receiver. If the receiver's list does not hold that id at that number, R2 applies.
- **T14 Soon.** While the link is not being closed (L8) and a task of it has not ended on the caller, or its end was told with handed-on work whose last report (T19) is still to come, the caller always has a request for reports open, or is about to send one at the intervals of T9. The receiver keeps such a request open until there is something to report or about 25 seconds have passed, or a newer one of the same link takes its place, and the caller sends the next one at once after every answer. Only a request that got no answer is followed by a wait. A report recorded while one is open is on the caller within five seconds, besides the time the network takes, if both servers stay up, no answer is lost and it fits on the first page. A report recorded between two requests comes with the next. When the link ends the asking ends with it, and a number of handed-on tasks still open stays as it was last told.
- **T15 Delivered once to who asked.** What becomes of an input is told to who asked for that input, and the end of a task also to who started it. For an agent of a session this means that it is put in front of that agent, marked as coming from another server, and never twice. Two kinds of news are not: what an asker may no longer see, because they have lost the place, and what reaches the agent of a received task's session, or of a helper of it, while no input of that task is being worked on, which would set it to work that nobody asked for. Both stay with the task, where whoever may see it can read it. When the caller does not know after a crash whether it was put there, it finds out from the session. If the session cannot tell, or is gone, it is not put there again and stays with the task, where people can read it, marked as possibly not delivered.
- **T16 Only the caller's own.** An answer is reported only if it answers an input of the caller's. Once somebody else has written in the session, the task is over (T21), and nothing said there from then on is reported.
- **T17 Limited size.** An answer longer than the limit of the version that its report is sent in is cut at that limit, and the report says so.

### 6.4 Stopping

- **T18 A stop wins.** Once the receiver has recorded a stop for a task id, it begins placing no input of that task, including when the stop arrives before the task itself. A start that arrives after its stop is refused for good, and the task stays Stopped. On the caller that refusal settles nothing: it learns from the stop's report that the task was Stopped (T22). An input it was placing at that moment is stopped with the rest before the task's end is reported.
- **T19 Ends what runs.** A stop ends the work under way in the task's session and everything the task set off at any time that has not ended: its helpers, and tasks that it or they handed on over the receiver's own links, for which the receiver asks for a stop as their caller. A task that fails ends the same work. The end of the task does not wait for tasks handed on. Its report says how many of them are not confirmed as ended at that moment. If there are any, one more report says how many are left, once nothing more can become known: each has ended, and has told its own last number if it had one to tell, or its link has ended. Both numbers count the tasks handed on directly, each once: as ended only when nothing that it handed on in its turn is open either, and as left when the end of it or of anything below it was never confirmed. Until the last report the caller shows the first number with the time it was told.
- **T20 Honest.** A stop is shown as done only when the receiver has confirmed that the task ended there. Until then it is shown as asked for. Work handed on further whose end is not confirmed is shown beside it.
- **T21 From either side.** A task that has not ended is Stopped at the receiver, and the caller is told, when a person there, or an agent of another session that is no helper of this one, writes in the task's session, or when anybody but the caller stops its work, archives it or removes it. A stop, an archiving and a removal end everything that T19 names. Writing ends only the tasks handed on: the agent and its helpers go on with what was written. From then on the session belongs to the receiver's people and is no longer the task, though C1 still holds for it. Allowing or refusing a step that the agent asks about is not writing in the session.
- **T22 An end that came first stands.** The caller learns that a task has Failed or was Stopped from the reports alone, in their order, so an answer given before the stop is never missed. The receiver answers a stop that it has recorded it, whether or not the task had already ended, in which case the stop changes nothing. Only two stops have no report to follow and are answered with the outcome itself: of a start whose refusal for good was on record before any stop of it came, with that refusal, and of an unknown task on a full link (Q7), as stopped.

## 7. Links do not chain

- **C1 Off by default.** A task reaches a session when the session runs or ran it, when a session it had reached makes another one, or when such a session writes to another one. A reached session cannot hand work over (a start or a follow-up) over the receiver's own links. The only exception is C3. This is checked when the work is asked for, and what was recorded before that is still delivered. It holds for as long as the session exists, also when the link is gone from the list. It never bars a stop of what was handed over before. Somebody who needs the links again starts a new session.
- **C2 Decided by the server that would pass the work on.** That server checks it from its own records, never from what a message claims.
- **C3 When allowed.** An offer can allow onward delegation. It holds for a task's session and its helpers, as long as only that task has reached them, and not by way of a session outside these, the task has not ended, and its link has neither expired nor ended. Every task carries how many links it has crossed, counting the one it is sent over. A server that hands over work of its own sends 1. Work handed on by a task's session or its helpers sends one more than that task's count. A receiver refuses a task that has crossed more than three. Each server takes the count from the caller it has a link with, so the limit ends loops between honest servers and is no defence against a dishonest one.
- **C4 What this does not cover.** Text can still travel from a task to another session in other ways: a file or a document both can open, or a person who carries it. People who need a hard border give links a place that shares nothing with others. The offer's form says so.

## 8. What each side sees

| | The caller sees | The receiver sees |
| --- | --- | --- |
| About the other server | The name it gives itself, its addresses, the link's limits and expiry, when it last answered | The name the caller gives itself and the name the receiver's administrator gave the link, when it last asked |
| About a task | State, its own inputs, answers to them, the kind of a failure, whether it was stopped by the caller or at the receiver, how much work handed on is not confirmed as ended | The whole session, as any session there, and who asked as the caller states it |
| Never from the link itself | Other sessions, places or people, the transcript, tool calls, folders, models used, secrets. An answer is the agent's own words, and can quote anything that agent can see | Anything on the caller but what its requests carry |

- **V1 Named origin.** The receiver's people can always tell a task's session from their own, and which link it came through.
- **V2 Claims marked.** A name or origin that another server states about itself is shown as its claim.
- **V3 Text from elsewhere.** Everything another server sends or announces that is shown or given to an agent, such as inputs, answers, names and the words of a refusal, is untrusted text. They are shown as text, and agents get them marked as coming from another server.
- **V4 Record.** Each side keeps a list of a link's tasks with who asked, when, and how it ended, until an administrator takes the link off the list, also when the link has ended, or until the 30 days of L10 are over.
- **V5 Secrets stay secret.** Codes, keys and the secrets kept with an offer never appear in logs, errors, lists, backups in clear, or anything an agent can read.

## 9. Finding servers

- **D1 Suggestions only.** Discovery gives a person a list of addresses that may be servers that can be linked. It never forms, changes or uses a link, and a found server still needs an offer code from its own administrator.
- **D2 Nothing secret leaves.** Looking for servers sends no code, key, sign-in or name of a person to anything it finds.
- **D3 Asked for.** A server looks for others only while a person asks it to. It announces itself only if an owner turned that on, and an announcement holds a name the owner chose, an address and the protocol version.
- **D4 Untrusted.** What is found is shown as unverified. Choosing an entry only fills in an address, for a link being formed or when its administrator at the caller changes the addresses of one in use (Q9). Nothing is tried until that administrator accepts it, and forming a link still needs a code.
- **D5 Sources are separate.** Each source (the local network, a private overlay network, a hosted directory) can be missing, off or failing without affecting the others or any link.

## 10. Restores and failures

- **R1 A restored server ends its links.** A server that finds its records put back from an older copy records the end of every link it holds before it does anything else with them: places an input, lets a session of one of its tasks go on, answers a request or sends one. A link into it ends as if revoked (L7). A link out of it is recorded as closing and then closed as its administrator would (L8), and its tasks that had not ended are Lost at once. To find this out a server keeps a mark apart from its records that says how far they had come. It is renewed with every change, before anything that rests on the change leaves the server or is placed. Records that are behind the mark, or have none, were put back, by whatever means. Its offers are withdrawn. Its people are told which links ended, and can form them again. A link formed after the copy was made is one it does not know. If the receiver was restored, the caller finds it out of reach. If the caller was, the receiver only sees that nobody asks any more, and a task may run there to its end. In both cases an administrator of the side that still knows the link ends it.
- **R2 The other side may notice.** Something missing on one side shows that one of the two went back to older records without noticing. A caller ends the link as if its administrator had closed it when its receiver lacks something it had confirmed or reported, or reports about a task or an input that the caller never recorded. A receiver ends it as if revoked when the caller names a report that is not in its list under that number and id. Whoever finds it ends that one link only, since the other side's word is all it has, and tells the link's administrators that one of the two servers may hold old records. It tells its owners the same, and only to them it gives the list of its other links, which may need to be ended too. It gives the other side the same reason, the caller with its closing and the receiver with its answer, so that they are told as well.

| What happens | What the design gives |
| --- | --- |
| The connection drops in the middle of a request | The caller does not know the outcome and repeats the request. It gets the recorded answer, or a fresh one if the first was a refusal for now (Q3, T3, T7) |
| The receiver restarts while a task runs | The session resumes on the receiver; the caller reconnects and goes on from its last report (T13) |
| The receiver crashes between recording a task and placing its input | It goes on from its record on its next start, and places the input unless that already happened, cannot be told any more, or a stop has come (T7, T8, T18) |
| The caller restarts after an agent asked for a task | It goes on from its record: what is not confirmed is sent unless a stop was asked for, and what is confirmed is followed (T6, T9, T13) |
| The caller is off for days | The receiver keeps working and keeps the reports for as long as it keeps the link's record (V4) |
| The receiver is unreachable when a stop is asked | The stop is recorded, shown as not confirmed (T20) and sent until confirmed (T9); a start of that task that arrives after the stop never runs (T18) |
| The stop overtakes the start | The task never runs (T18) |
| The link is revoked while tasks run | They are stopped, and the caller's next request is told that the link was revoked, as long as the receiver still has it on its list. The caller shows that and marks every task Lost whose end it does not know (L7, Q6) |
| The link expires while tasks run | They run on, and can be followed and stopped (L6) |
| Either server is restored from an older backup | It ends every link the backup holds, and the tasks whose end the caller does not know become Lost. A link formed since then is ended by hand on the other side (R1) |
| A server goes back to older records and does not notice | Whichever side finds something missing ends the link (R2). What can happen before that is in section 11 |
| Something else answers at the receiver's address, or a carrier answers with an error | It cannot authenticate its answer, so nothing changes on the caller but what it shows about reachability (Q6) |
| Clocks differ between the servers | The receiver's clock alone decides an offer's life and a link's expiry. Each side's own clock measures only how long that side waits (F5, L10, T9), and no outcome depends on comparing the two |

## 11. Accepted limits

- Somebody who takes a link's stored key from either server can read all traffic of the link that they recorded, also after the link has ended. They can act as the caller until the link is revoked at the receiver. If they can also answer in the receiver's place, they can act as the receiver until the link is removed at the caller, and the caller then never hears of a revocation. So a stolen key is a reason to end the link on both sides.
- A crash in the middle of a step can make the receiver's agent repeat an effect of that step, such as a command, if the server's own recovery runs the step again. This is the same risk as for every session there.
- A machine put back whole, with everything on it, may not notice that its records are old. Until one side finds something missing (R2), which may be never, an input that ran after the copy was made can run again or be told as refused or dropped, a link revoked after it can work again, and an agent can ask again for something it had asked for. Whoever puts a machine back that way removes the mark of R1 before the server is started again. The server then knows that its records are old and ends its links itself. Ending links before the machine is put back does not help, because that is undone with the rest.
- A carrier can delay or drop messages. It can keep a stop from arriving. That is why an unconfirmed stop is shown as such and why the receiver's people can stop a task themselves.
- The receiver's operator sees everything a task does. Handing work to a server means trusting whoever runs it with that work.
- The caller's text can try to talk the receiver's agent into something. The place bounds what that agent can do, which is why the link is bound to a place and why the offer's form recommends one made for the purpose. The same holds the other way round: an answer can try to talk the caller's agent into something. It is marked and is no instruction from a person there (V3), and the caller's agent can do with it only what its own place allows.
