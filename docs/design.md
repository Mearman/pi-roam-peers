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
| Administrator | A person who may decide, on one side, who uses a place and how. |

## 2. Scope

In scope: forming, limiting, expiring and ending links; handing over tasks and follow-ups; reports back; stopping; recovery from restarts and lost connections; what each side shows; finding candidate servers nearby.

Out of scope, each with the reason:

- Sharing files, shells or credentials between servers. The task's agent uses what its own place on the receiver gives it.
- Showing the caller a session's transcript. Answers are enough to use the result, and a transcript can hold what the receiver's people never meant to send.
- Moving a session from one server to another.
- Passing a receiver's approval questions to the caller. The people at the receiver answer them there.
- Keeping links alive across a receiver restored twice from one backup, so that two copies run at once. Nothing in the protocol can tell the copies apart.

## 3. Links

- **L1 One way.** A link lets the caller hand work to the receiver and gives the receiver nothing on the caller beyond answering the caller's requests. Work in both directions takes two links, each formed by its own receiver's administrator.
- **L2 Made by the receiver.** A link starts with an offer that an administrator of a place on the receiver makes for that place. No message from another server creates, widens or extends a link.
- **L3 Bound to a place.** Every task of a link runs in the link's place. A task has the tools, machines, models and instructions that the place gives the person who made the offer, limited by L4 and never more than that person has there at the moment the task starts. When that person loses the right to start sessions in the place, new tasks are refused.
- **L4 Limited.** An offer states what the link allows, and the receiver checks it on every request:

  | Limit | Meaning | Default |
  | --- | --- | --- |
  | Follow-ups | Whether the caller may send further inputs to its tasks | Allowed |
  | Tasks at once | The most tasks of this link that may be unfinished at the same time | 3 |
  | Onward delegation | Whether a task's agents may hand work over the receiver's own links (section 7) | Not allowed |
  | Expiry | When the link stops accepting new work | 30 days after the link is formed, at most 365 |

  Starting a task, reading its reports and stopping it are always part of a link.
- **L5 Only its own tasks.** A caller can name only tasks it started over the same link. It cannot list, read or affect any other session, place, person or link of the receiver, and a request that tries is answered as if the thing named did not exist.
- **L6 Expiry.** After its expiry a link accepts no new task and no follow-up. Reading reports and stopping still work, so work already handed over can be followed and ended. An administrator of the receiver may set a later expiry, and may tighten or loosen the limits in L4; the change applies from the next request. Tightening does not end tasks already running.
- **L7 Ended by the receiver.** An administrator of the receiver can revoke a link at any time, whether or not the caller is reachable. From that moment every request over it is refused, including reading and stopping, its key is destroyed, and its unfinished tasks are stopped. A revoked link never works again.
- **L8 Ended by the caller.** An administrator of the caller can remove a link. The caller first asks the receiver to close it, which does on the receiver what revoking does. If the receiver cannot be reached, the caller keeps asking until it is answered or the link's expiry passes, shows that the closing is not confirmed, and uses the link for nothing else meanwhile.
- **L9 Who may use it on the caller.** A link belongs to a place on the caller. Agents and people there may use it only as that place's administrators allow, and agents may be refused it altogether.

## 4. Forming a link

- **F1 Two people, one code.** An administrator of the receiver makes an offer and gives its code to an administrator of the caller by a route they already trust. The two can be the same person.
- **F2 One use, short life.** An offer is used once, lasts at most ten minutes, and can be withdrawn before it is used. Making an offer shows the code once; it cannot be shown again.
- **F3 The code stays off the wire.** The code is never sent to any server, in whole or in a form from which it can be recovered. Each side proves to the other that it knows the code. So a server that answers at the wrong address, or a relay in between, learns nothing it can use and cannot take the place of either side.
- **F4 Fresh key.** Forming a link gives both sides a new key known to them alone. Somebody who recorded the whole exchange and learns the code later still cannot compute the key.
- **F5 A lost answer is harmless.** If the answer to the caller's redemption is lost, the same redemption sent again gets the same answer. A different redemption of a used offer is refused. Exactly one link comes out of an offer.
- **F6 Confirmed by use.** The receiver shows a new link as waiting until the first request that proves the caller has the key. A link not confirmed within ten minutes of its redemption is removed. The caller sends that first request as part of forming the link.
- **F7 Terms shown first.** Before the caller's administrator completes a link, they see the receiver's name for itself, the address and, once formed, the limits. The receiver's administrator sees the name the caller gives itself, marked as the caller's own claim.

## 5. Requests

- **Q1 Protected end to end.** Every request and answer over a link is encrypted and authenticated between the two servers with the link's key, whatever carries it. A carrier that reads everything learns the sizes, the timing, the addresses and which link is in use, and nothing else. A message altered, made for another link, for the other direction, or for another request is refused.
- **Q2 Independent of the route.** A link names one or more addresses for its receiver. Any address that leads to the same receiver serves the link, and the caller may change them without forming a new link. An address is never evidence of identity. The key is.
- **Q3 Safe to repeat.** Every request is either a read or carries an id chosen by the caller that makes a repeat have no further effect. No request undoes another. So a request delayed, repeated or replayed by anyone, at any time, changes nothing that its first delivery did not change.
- **Q4 Same id, same content.** A repeat of an id with different content is refused and changes nothing.
- **Q5 Refusals are uniform to strangers.** Somebody without a valid key gets the same answer whether or not the link, task or offer they name exists. Somebody with a valid key is told why in words.
- **Q6 Bounded.** The receiver limits the size of every message, and the work it does for a message before it has authenticated it does not grow with the number of its links or tasks.
- **Q7 Versions.** Each message names its protocol version. A server answers a version it does not support by naming those it does. There is no fallback to weaker protection.
- **Q8 No wandering.** The caller sends requests only to the addresses its administrator accepted, does not follow redirections, and refuses an address that gives no transport encryption unless it is the same machine.

## 6. Tasks

### 6.1 States

A task has one state on each side. The receiver's is the truth; the caller's says what the caller knows.

Receiver:

| State | Meaning | Next |
| --- | --- | --- |
| Accepted | Recorded, its session or first input not yet in place | Working, Failed, Stopped |
| Working | An input is being worked on or waits its turn | Answered, Failed, Stopped |
| Answered | Every input has been worked on and answered | Working (a follow-up), Failed, Stopped |
| Failed | The task cannot go on | none |
| Stopped | Ended by the caller, by a person at the receiver, or with its link | none |

Caller, in addition: **Waiting** (not yet confirmed by the receiver), **Stopping** (a stop is asked for and not yet confirmed), **Refused** (the receiver refused it for good), **Lost** (the receiver no longer knows a task it had confirmed).

- **T1 One session per task.** Each task runs in a new session made for it, which no other task shares. Its name and its first input say which link it came through and that the text came from another server.
- **T2 Ends are final.** Failed, Stopped, Refused and Lost never change. Work that should go on after an end is a new task.
- **T3 Unfinished.** Accepted and Working tasks count towards "tasks at once". A start over that limit is refused for now: the caller keeps the task Waiting and tries again.
- **T4 Follow-ups.** The receiver holds a follow-up until the task's agent has finished the work under way, then places it. Inputs of one task are worked on one at a time, in the order the caller gave them.

### 6.2 Once, never twice

- **T5 Written before sent.** The caller records a task, with its id, before the first attempt to send it, and the same for every follow-up and stop. After a restart it goes on from the record.
- **T6 Written before done.** The receiver records a task's id and content before it acts on it, and answers a repeat from the record. It remembers ids for as long as the link exists.
- **T7 At most once.** An input is placed in front of an agent at most once, whatever crashes, repeats, restarts or losses happen on either side or between. When the receiver cannot tell whether an input was placed, it finds out before it acts again, and never places it on a guess.
- **T8 Until it is known.** The caller keeps trying to deliver a recorded task until the receiver confirms or refuses it, somebody stops it, or the link ends. Attempts grow further apart, up to one minute. What is not confirmed is never shown as done.
- **T9 A repeated ask is one task.** An agent's request to hand work over that is run again after a restart of the caller gives the same task, not another one.
- **T10 Not sent again after confirmation.** The caller never sends the start of a task the receiver once confirmed. If the receiver does not know such a task (restored from an older backup), the caller marks it Lost and tells whoever asked.

The session's own recovery is the receiver's: after a crash a server may ask its model again for the step it was in, as it does for its own sessions. That is one input, worked on once to its end.

### 6.3 Reports

- **T11 Numbered.** The receiver keeps, per link, a numbered list of reports: a task was accepted, an input was answered (with the answer), a task failed (with a reason in words) or was stopped (by whom: caller, receiver or link). A report is recorded with the change it tells.
- **T12 Followed from where it stopped.** The caller remembers the number of the last report it has recorded and asks for the ones after it. After a restart or a lost connection on either side it goes on from there, so no report is missed and none counts twice.
- **T13 Soon.** While both servers are up and connected, a report reaches the caller without waiting for a fixed polling interval.
- **T14 Delivered once to who asked.** An answer or an end of a task that a session's agent started is put in front of that agent once, marked as coming from another server. If that session is gone, the report stays with the task, where people can read it.
- **T15 Only the caller's own.** An answer is reported only if it answers an input of the caller's. What people at the receiver write in the session, and what the agent answers them, is not reported.
- **T16 Limited size.** An answer longer than the protocol's limit is cut at the limit, and the report says so.

### 6.4 Stopping

- **T17 A stop wins.** Once the receiver has recorded a stop for a task id, it begins placing no input of that task, including when the stop arrives before the task itself. An input it was placing at that moment is stopped with the rest before the stop is confirmed.
- **T18 Stops what runs.** A stop ends the work under way in the task's session, including work the session has handed to helpers of its own, in the way a person's stop there does.
- **T19 Honest.** A stop is shown as done only when the receiver has confirmed that the task ended. Until then it is shown as asked for, and the caller keeps trying (T8).
- **T20 From either side.** A person who may stop the session at the receiver can stop it there, and the caller is told. Archiving or removing the session stops the task too.
- **T21 An answer that came first stands.** If a task was answered before the stop arrived, the answer is still reported, followed by the stop.

## 7. Links do not chain

- **C1 Off by default.** A session that runs a task cannot use the receiver's own links, and neither can a session made by the agents of such a session, at any remove.
- **C2 Decided by the server that would pass the work on.** That server checks it from its own records, never from what a message claims.
- **C3 When allowed.** An offer can allow onward delegation. Every task then carries how many links it has crossed, the server that passes it on adds one, and a receiver refuses a task that has crossed more than three.
- **C4 What this does not cover.** If a place lets the task's agent write to another session that has links of its own, that other session's agent decides for itself what to do with the text. People who need a hard border give links a place with no such connection. The offer's form says so.

## 8. What each side sees

| | The caller sees | The receiver sees |
| --- | --- | --- |
| About the other server | The name it gives itself, its addresses, the link's limits and expiry, when it last answered | The name the caller gives itself and the name the receiver's administrator gave the link, when it last asked |
| About a task | State, its own inputs, answers to them, the reason of a failure, who stopped it (caller, receiver or link) | The whole session, as any session there, and who asked as the caller states it |
| Never | Other sessions, places or people, the transcript, tool calls, folders, models used, secrets | Anything on the caller but what its requests carry |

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

## 10. Failures

| What happens | What the design gives |
| --- | --- |
| The connection drops in the middle of a request | The caller does not know the outcome, repeats the request, and gets the recorded answer (Q3, T6) |
| The receiver restarts while a task runs | The session resumes on the receiver; the caller reconnects and goes on from its last report (T12) |
| The receiver crashes between recording a task and placing its input | It finishes from its record on its next start and places the input once (T6, T7) |
| The caller restarts after an agent asked for a task | It goes on from its record: unconfirmed tasks are sent, confirmed ones followed (T5, T12) |
| The caller is off for days | The receiver keeps working and keeps the reports until the link is removed |
| The receiver is unreachable when a stop is asked | The stop is recorded, shown as not confirmed and sent until confirmed (T19); a start of that task still on its way is refused by T17 once the stop arrives |
| The stop overtakes the start | The task never runs (T17) |
| The link is revoked while tasks run | They are stopped, the key is destroyed, and the caller's next request is refused as a stranger's. The caller says the link no longer works and marks its unfinished tasks Lost (L7, Q5) |
| The link expires while tasks run | They run on, and can be followed and stopped (L6) |
| The receiver is restored from an older backup | Confirmed tasks it no longer knows become Lost on the caller and are not sent again (T10) |
| The caller is restored from an older backup | Tasks it sends again carry the same ids and change nothing; reports it lost are read again (T6, T12) |
| Clocks differ between the servers | Nothing but the expiry and the offer's life depends on a clock, and both are judged by the receiver's alone |

## 11. Accepted limits

- Somebody who takes a server's stored key can act as that server on that link, and can read traffic of the link they recorded, until the link is revoked. The key is kept as the server keeps its other secrets.
- A carrier can delay or drop messages. It can keep a stop from arriving. That is why an unconfirmed stop is shown as such and why the receiver's people can stop a task themselves.
- The receiver's operator sees everything a task does. Handing work to a server means trusting whoever runs it with that work.
- The caller's text can try to talk the receiver's agent into something. The place bounds what that agent can do, which is why the link is bound to a place and why the offer's form recommends one made for the purpose.
