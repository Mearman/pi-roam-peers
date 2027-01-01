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
- **L2 Made by the receiver.** A link starts with an offer that an administrator of a place on the receiver makes for that place. No message from another server creates, widens or extends a link.
- **L3 Bound to a place.** Every task of a link runs in the link's place. A task has the tools, machines, models and instructions that the place gives the person who made the offer, limited by L4 and never more than that person has there at the moment the task starts. When that person loses the right to start sessions in the place, new tasks are refused.
- **L4 Limited.** An offer states what the link allows, and the receiver checks it on every request:

  | Limit | Meaning | Default |
  | --- | --- | --- |
  | Follow-ups | Whether the caller may send further inputs to its tasks | Allowed |
  | Tasks at once | The most tasks of this link that may be Accepted or Working (section 6.1) at the same time | 3 |
  | Onward delegation | Whether a task's agents may hand work over the receiver's own links (section 7) | Not allowed |
  | Expiry | When the link stops accepting new work | 30 days after the link is formed, at most 365 |

  Starting a task, reading its reports and stopping it are always part of a link.
- **L5 Only its own tasks.** A caller's ids mean something only within its own link. It cannot list, read or affect any other session, place, person or link of the receiver, and a request that names a task its link does not hold is answered that the task is not known. A stop is the one request recorded for an id not known yet (T18).
- **L6 Expiry.** After its expiry a link accepts no new task and no follow-up. Reading reports and stopping still work, so work already handed over can be followed and ended. An administrator of the link at the receiver may set a later expiry, and may tighten or loosen the limits in L4; the change applies from the next request. Every answer over a link carries its limits and expiry as they are then, which is how the caller learns of a change. Tightening does not end tasks already running.
- **L7 Ended by the receiver.** An administrator of the link at the receiver can revoke it at any time, whether or not the caller is reachable. From that moment every request over it, including reading and stopping, gets one answer, that the link was revoked, and its unfinished tasks are stopped. The receiver keeps the key for that answer alone, also past the expiry, until an administrator takes the ended link off the list, which says whether the caller has had the answer. A revoked link never works again.
- **L8 Ended by the caller.** An administrator of the link at the caller can remove it. The caller first asks the receiver to close it, which does on the receiver what revoking does. If the receiver cannot be reached, the caller keeps asking, shows that the closing is not confirmed and that tasks may still run there, and uses the link for nothing else meanwhile. Only an administrator ends the asking before it is answered.
- **L9 Who may use it on the caller.** A link belongs to a place on the caller. Agents and people there may use it only as that place's administrators allow, and agents may be refused it altogether.

## 4. Forming a link

- **F1 Two people, one code.** An administrator of the receiver makes an offer and gives its code, by a route they already trust, to an administrator of the place on the caller that the link will belong to. The two can be the same person.
- **F2 One use, short life.** An offer is used once, lasts ten minutes from its making, and can be withdrawn before it is used. Its code holds at least 128 random bits. Making an offer shows the code once; it cannot be shown again.
- **F3 The code stays off the wire.** The code is never sent to any server, in whole or in a form from which it can be recovered. Each side proves to the other that it knows the code, and the proof covers everything the two send while forming the link. So a server that answers at the wrong address, or a relay in between, learns nothing it can use, cannot take the place of either side and cannot change what either is told.
- **F4 Fresh key.** Forming a link gives both sides a new key known to them alone. Somebody who recorded the whole exchange and learns the code later still cannot compute the key.
- **F5 A lost answer is harmless.** If the answer to the caller's redemption is lost, the same redemption sent again gets the same answer until the link is confirmed or ended (F6), even after the offer's ten minutes. A different redemption of a used offer is refused. At most one link comes out of an offer.
- **F6 Confirmed by use.** The caller's first request over the new link confirms it, carries nothing else, and is sent as part of forming the link. Until it is answered the caller uses the link for nothing. The receiver shows the link as waiting until that request comes, and ends a link not confirmed within ten minutes of its redemption as it ends a revoked one (L7). The caller repeats the request until it is told that the link is in use or ended, and shows meanwhile that the forming is not finished. Its administrator may give it up.
- **F7 Terms shown first.** The code carries the receiver's name for itself, its addresses, the limits and the expiry. The caller's administrator sees them, and can decline, before anything is sent. The receiver's administrator sees the name the caller gives itself, marked as the caller's own claim.

## 5. Requests

- **Q1 Protected end to end.** Every request and answer over a link is encrypted and authenticated between the two servers with the link's key, whatever carries it. A carrier that reads everything learns the sizes, the timing, the addresses, the protocol version and which link is in use, and nothing else. A message altered, made for another link, for the other direction, or for another request is refused.
- **Q2 Independent of the route.** A link names one or more addresses for its receiver. Any address allowed by Q9 that leads to the same receiver serves the link, and the caller's administrator may change them without forming a new link. An address is never evidence of identity. The key is.
- **Q3 Safe to repeat.** Every request is either a read or carries an id chosen by the caller, and takes effect at most once, however often it is delivered. No request undoes another. So a request delayed, repeated or replayed by anyone, at any time, does nothing beyond what the caller asked for once. A start or a follow-up refused for now has had no effect yet, so a later delivery of it may still be accepted (T3).
- **Q4 Same id, same content.** A repeat of an id with different content is refused and changes nothing.
- **Q5 Refusals are uniform to strangers.** Somebody without a valid key gets the same answer whether or not the link, task or offer they name exists. Somebody with a valid key is told why in words.
- **Q6 Only the receiver's word ends anything.** The caller records an end of a task or a link only on an answer it has authenticated, or when its own administrator gives the link up, which makes its unfinished tasks Lost. It never gives a link up by itself. An answer that is not authenticated, such as a stranger's refusal or an error from a carrier, counts as no answer: the caller shows that the receiver cannot be reached and keeps trying (T9).
- **Q7 Bounded.** Each side limits the size of what it accepts from the other before reading it. The work the receiver does for a message it has not authenticated does not grow with the number of its links or tasks. A link remembers at most 10,000 ids. Once it is full it accepts no new start or follow-up, and a stop for an id it does not hold is answered as done without a record, because that task can no longer start.
- **Q8 Versions.** Each message names its protocol version. A server answers a version it does not support by naming those it does. That answer cannot be authenticated, so the caller shows it as a hint to whoever looks at the link and changes nothing else. There is no fallback to weaker protection.
- **Q9 No wandering.** The caller sends requests only to the addresses its administrator accepted, does not follow redirections, and refuses an address whose connection is not itself encrypted and checked against the address's name, whatever network it runs over, unless it is the same machine.

## 6. Tasks

### 6.1 States

A task has one state on each side. The receiver's is the truth; the caller's says what the caller knows.

| Receiver's state | Meaning | Next |
| --- | --- | --- |
| Accepted | Recorded, its session or first input not yet in place | Working, Failed, Stopped |
| Working | An input is being worked on or waits its turn | Answered, Failed, Stopped |
| Answered | Every input so far has ended (T5), and the task rests | Working (a follow-up), Failed, Stopped |
| Failed | The task cannot go on | none |
| Stopped | Ended by the caller or at the receiver, also before it started | none |

| Caller's state | Meaning | Next |
| --- | --- | --- |
| Waiting | Recorded, not yet confirmed by the receiver | any other |
| Running | Confirmed, and an input has not ended | Answered, Stopping, Failed, Stopped, Lost |
| Answered | Every input has ended, as far as the caller knows | Running, Stopping, Failed, Stopped, Lost |
| Stopping | A stop is asked for and not yet confirmed | Failed, Stopped, Refused, Lost |
| Failed, Stopped | As the receiver reported | none |
| Refused | The receiver refused the start for good, so nothing ran | none |
| Lost | How the task ended cannot be known any more, because its link ended first | none |

A task has ended when it is Failed, Stopped, Refused or Lost. An Answered task has not ended.

- **T1 One session per task.** Each task runs in a new session made for it, which no other task shares. Its name and its first input say which link it came through and that the text came from another server.
- **T2 Ends are final.** Failed, Stopped, Refused and Lost never change. Work that should go on after an end is a new task.
- **T3 Tasks at once.** Accepted and Working tasks count towards the limit in L4. A start over the limit, and a follow-up that would make an Answered task count again, is refused for now. A refusal for now is not recorded against the id, and the caller tries again (T9).
- **T4 Follow-ups.** The receiver holds a follow-up until the task's agent has finished the work under way, then places it. Inputs of one task are worked on one at a time, in the order the caller gave them. Each input has its own outcome on the caller: waiting, accepted, ended, refused, or dropped. A refused follow-up leaves its task as it is. One still held when its task ends is dropped, which means it was never worked on. Whoever asked is told of either.
- **T5 End of an input.** An input ends when the work it started in the session has come to rest. It ends with an answer, which is the agent's last message of that work, or with the fact that the agent wrote no reply. Work that ends in an error the session does not recover from by itself ends the task as Failed.

### 6.2 Once, never twice

- **T6 Written before sent.** The caller records every start, follow-up and stop, with its id, before the first attempt to send it. After a restart it goes on from the record.
- **T7 Written before done.** The receiver records the id and content of every start, follow-up and stop before it acts on it, also of one it refuses for good, and answers a repeat from the record. So a request once refused is not accepted later because a limit was loosened. It remembers ids for as long as the link exists.
- **T8 At most once.** An input is placed in front of an agent at most once, whatever crashes, repeats, restarts or losses happen on either side or between. When the receiver does not know after a crash whether an input was placed, it finds out from the session before it acts again. If the session cannot tell, the task ends as Failed with that reason.
- **T9 Until it is known.** The caller keeps trying to deliver a start, follow-up or stop until the receiver confirms it or refuses it for good, or the link ends. Attempts grow further apart, up to one minute, and up to one hour once the receiver has given no authenticated answer for a day. A start or follow-up is also given up when its task is stopped; the stop itself is still delivered. What is not confirmed is never shown as done.
- **T10 A repeated ask is one task.** An agent's request to hand work over that is run again after a restart of the caller gives the same task, not another one.
- **T11 Not sent again after confirmation.** The caller never sends a start or a follow-up that the receiver once confirmed. A receiver that does not know what it confirmed has gone back to older records, and R2 applies.

How a session recovers from a crash in the middle of a step is the receiver's own affair, the same for a task as for its other sessions. It may ask its model again, and a step whose outcome was not recorded may run again under that server's rules. The link adds no repetition to that and cannot remove it (section 11).

### 6.3 Reports

- **T12 Numbered.** The receiver keeps, per link, a numbered list of reports: a task was accepted, an input ended (with its answer, or that there was no reply), a task failed (with a reason in words) or was stopped (by the caller or at the receiver). A report of an end names the follow-ups dropped with it. A report is recorded together with the change it tells, and has an id of its own besides its number.
- **T13 Followed from where it stopped.** The caller records each report together with its number and id, and asks for the ones after the last it has, naming both. After a restart or a lost connection on either side it goes on from there, so no report is missed and none counts twice. If the receiver's list does not hold that id at that number, R2 applies.
- **T14 Soon.** While both servers are up and can reach each other, a report is on the caller within five seconds of being recorded, besides the time the network takes.
- **T15 Delivered once to who asked.** An answer, an end or a refusal of a task that a session's agent started is put in front of that agent at most once, marked as coming from another server. When the caller does not know after a crash whether a report was put there, it finds out from the session. If the session cannot tell, or is gone, the report is not put there again and stays with the task, where people can read it, marked as possibly not delivered.
- **T16 Only the caller's own.** An answer is reported only if it answers an input of the caller's. Once a person at the receiver has written in the session, the task is over (T21), and nothing said there from then on is reported.
- **T17 Limited size.** An answer longer than the protocol's limit is cut at the limit, and the report says so.

### 6.4 Stopping

- **T18 A stop wins.** Once the receiver has recorded a stop for a task id, it begins placing no input of that task, including when the stop arrives before the task itself. An input it was placing at that moment is stopped with the rest before the stop is confirmed.
- **T19 Stops what runs.** A stop ends the work under way in the task's session, including helpers that session started on the receiver. For tasks that session handed on over the receiver's own links (section 7) the receiver asks for a stop as their caller. The first stop does not wait for that, and its confirmation says how many of them are not confirmed as ended.
- **T20 Honest.** A stop is shown as done only when the receiver has confirmed that the task ended there. Until then it is shown as asked for. Work handed on further whose end is not confirmed is shown beside it.
- **T21 From either side.** When a person at the receiver writes in the task's session, stops its work, or archives or removes the session, the task is Stopped at the receiver and the caller is told. From then on the session is that person's and no longer the task. Allowing or refusing a step that the agent asks about is not writing in the session.
- **T22 An end that came first stands.** If an input ended before the stop was recorded, its report is still made, followed by the stop. A stop of a task that has already ended changes nothing and is answered with that end.

## 7. Links do not chain

- **C1 Off by default.** A session that runs a task cannot use the receiver's own links. Neither can a session made by the agents of such a session, nor a session that has had a message from them, at any remove.
- **C2 Decided by the server that would pass the work on.** That server checks it from its own records, never from what a message claims.
- **C3 When allowed.** An offer can allow onward delegation. Every task then carries how many links it has crossed, the server that passes it on adds one, and a receiver refuses a task that has crossed more than three. Each server takes the count from the caller it has a link with, so the limit ends loops between honest servers and is no defence against a dishonest one.
- **C4 What this does not cover.** Text can still travel from a task to another session in other ways: a file or a document both can open, or a person who carries it. People who need a hard border give links a place that shares nothing with others. The offer's form says so.

## 8. What each side sees

| | The caller sees | The receiver sees |
| --- | --- | --- |
| About the other server | The name it gives itself, its addresses, the link's limits and expiry, when it last answered | The name the caller gives itself and the name the receiver's administrator gave the link, when it last asked |
| About a task | State, its own inputs, answers to them, the reason of a failure, who stopped it (caller, receiver or link) | The whole session, as any session there, and who asked as the caller states it |
| Never from the link itself | Other sessions, places or people, the transcript, tool calls, folders, models used, secrets. An answer is the agent's own words, and can quote anything that agent can see | Anything on the caller but what its requests carry |

- **V1 Named origin.** The receiver's people can always tell a task's session from their own, and which link it came through.
- **V2 Claims marked.** A name or origin that another server states about itself is shown as its claim.
- **V3 Text from elsewhere.** Inputs, answers, names and discovered details from another server are untrusted text. They are shown as text, and agents get them marked as coming from another server.
- **V4 Record.** Each side keeps a list of a link's tasks with who asked, when, and how it ended, for as long as the link exists.
- **V5 Secrets stay secret.** Codes and keys never appear in logs, errors, lists, backups in clear, or anything an agent can read.

## 9. Finding servers

- **D1 Suggestions only.** Discovery gives a person a list of addresses that may be servers that can be linked. It never forms, changes or uses a link, and a found server still needs an offer code from its own administrator.
- **D2 Nothing secret leaves.** Looking for servers sends no code, key, sign-in or name of a person to anything it finds.
- **D3 Asked for.** A server looks for others only while a person asks it to. It announces itself only if its administrator turned that on, and an announcement holds a name the administrator chose, an address and the protocol version.
- **D4 Untrusted.** What is found is shown as unverified. Choosing an entry only fills in the address.
- **D5 Sources are separate.** Each source (the local network, a private overlay network, a hosted directory) can be missing, off or failing without affecting the others or any link.

## 10. Restores and failures

- **R1 A restored server ends its links.** A server that finds its records put back from an older copy ends every link it holds before it answers or sends anything over one: a link into it as if revoked (L7), a link out of it as if closed by its administrator (L8). Its offers are withdrawn. Its people are told which links ended, and can form them again. So nothing revoked comes back, and nothing that ran before runs again.
- **R2 The other side notices.** A caller that finds its receiver without something the receiver had confirmed or reported ends the link as if closed by its administrator, and says why. A receiver ends a link in the same way when the caller names a report the receiver has not made yet.

| What happens | What the design gives |
| --- | --- |
| The connection drops in the middle of a request | The caller does not know the outcome, repeats the request, and gets the recorded answer (Q3, T7) |
| The receiver restarts while a task runs | The session resumes on the receiver; the caller reconnects and goes on from its last report (T13) |
| The receiver crashes between recording a task and placing its input | It finishes from its record on its next start and places the input once (T7, T8) |
| The caller restarts after an agent asked for a task | It goes on from its record: unconfirmed tasks are sent, confirmed ones followed (T6, T13) |
| The caller is off for days | The receiver keeps working and keeps the reports until the link is removed |
| The receiver is unreachable when a stop is asked | The stop is recorded, shown as not confirmed and sent until confirmed (T20); a start of that task still on its way is refused by T18 once the stop arrives |
| The stop overtakes the start | The task never runs (T18) |
| The link is revoked while tasks run | They are stopped, and the caller's next request is told that the link was revoked. The caller shows that and marks every task Lost whose end it does not know (L7, Q6) |
| The link expires while tasks run | They run on, and can be followed and stopped (L6) |
| Either server is restored from an older backup | It ends its links, and the tasks whose end the caller does not know become Lost (R1) |
| A server goes back to older records and does not notice | The other side does, as soon as something it was told is missing (R2) |
| Something else answers at the receiver's address, or a carrier answers with an error | It cannot authenticate its answer, so nothing changes on the caller but what it shows about reachability (Q6) |
| Clocks differ between the servers | The receiver's clock alone decides an offer's life and a link's expiry. No outcome depends on the caller's |

## 11. Accepted limits

- Somebody who takes a server's stored key can act as that server on that link until the link is revoked, and can read all traffic of the link that they recorded, also after that. The key is kept as the server keeps its other secrets.
- A crash in the middle of a step can make the receiver's agent repeat an effect of that step, such as a command, if the server's own recovery runs the step again. This is the same risk as for every session there.
- A machine put back whole, with everything on it, may not notice that its records are old. The other side notices when something is missing (R2). An input that was accepted after the copy was made, and whose acceptance the caller had not heard of, can then run a second time.
- A carrier can delay or drop messages. It can keep a stop from arriving. That is why an unconfirmed stop is shown as such and why the receiver's people can stop a task themselves.
- The receiver's operator sees everything a task does. Handing work to a server means trusting whoever runs it with that work.
- The caller's text can try to talk the receiver's agent into something. The place bounds what that agent can do, which is why the link is bound to a place and why the offer's form recommends one made for the purpose.
