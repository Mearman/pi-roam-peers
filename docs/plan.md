# Linking servers: implementation plan

How the [design](design.md) is built as a plugin for [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam), and in what order. Requirement ids (L1, Q3, T7) are the design's. Choices with reasons are in [decisions.md](decisions.md). The pieces, their order and the milestones are in [work.md](work.md), one GitHub issue each.

## 1. Ground

- Published `@earendil-works/pi-roam` 1.12.0 or newer 1.x, as peer and development dependency. Only its documented entry points (`/v1`, `/v1/server`, `/v1/worker`, `/v1/web`, `/v1/<plugin>`, `/v1/testing`) are imported.
- Node 26.15.1 or newer, which Pi Roam needs itself.
- The plugin is installed on both servers. Either can be caller, receiver or both.
- One repository, one plugin, published as source (Pi builds it). Plugin name `mearman.peers`.

## 2. Layout

```text
plugin.json                             the manifest
src/
  plugin.ts  messages.ts                the maker of names, every text people read
  contract.ts                           the kinds and their ids, for every host
  server.ts  worker.ts  web.tsx         the three facets: they only register what the folders below define
  blocks.ts  notices.ts                 the marked blocks for remote text, and the notices to owners
  core/                                 the protocol and the state machines: no import of Pi Roam, no I/O
    bytes.ts  error.ts  limits.ts  code.ts  address.ts  seal.ts  pairing.ts  wire.ts  backoff.ts
    receiver-task.ts  caller-task.ts
  receiver/                             store, routes, the task lane, the session watcher
  caller/                               store, client, sender, follower, delivery into sessions
  tools/                                the agents' tools
  page/                                 Settings parts, lists, the tools' cards
  discovery/                            the sources of suggested addresses
test/                                   one file per source file
e2e/                                    two real servers, a scripted model, a proxy that breaks connections
```

`src/core/` is what a later `pi` client would reuse. A lint rule allows it `node:crypto`, `@earendil-works/pi-schema` (schemas, types and checks from one definition) and its own files, and refuses every other import.

## 3. Kinds and who may do what

| Kind | What a thing of it is | Ticks |
| --- | --- | --- |
| `mearman.peers.incoming` | One link into this server, living in the place its tasks run in | Read: see its state and tasks (Admin, people). Manage: offer, withdraw, change limits and expiry, revoke (Admin, people only) |
| `mearman.peers.outgoing` | One link to another server, living in the place that may use it | Read: its state, its tasks with their inputs and answers (Viewer, agents too). Use: hand over, follow up, stop (people at Participant; agents at Participant). Manage: enter a code, change addresses, close, and stop a task without Use (Admin, people only) |
| `mearman.peers.tools` | The agents' tools with a switch each (`toolSwitches`), seeded in Pi | As every tool set |

Both link kinds are configuration, made by people at Admin only (`make: { atLeast: admin, for: "people" }`), and are not `override` kinds. Use is taken from a person, a group or one session's agents through Pi's own Share. Pi has no row for all of a place's agents, so an outgoing link has a switch of its own for them, on for a new link, which the server checks at every ask but a session's stop of what it handed over (L9).

A code never travels in a make's input, because Pi keeps inputs to the kind's schema and its docs rule secrets out. The thing is made first, then `incoming.offer()` answers the code once and `outgoing.redeem({ code })` takes it.

## 4. Wire protocol, version 1

### 4.1 Carriage

- One route: `POST /x/mearman.peers/v1`, public, JSON in and out, body at most 1 MiB. Pi already refuses foreign origins and unknown host names before the handler.
- Every failure before a message is authenticated (no such link or offer, a used or ended offer, a bad seal, a malformed body, but not an unsupported version) answers HTTP 404 with the same empty JSON object. Everything after answers HTTP 200 with a sealed answer.
- A version the server does not speak answers HTTP 200 with `{ "versions": [1] }`, unsealed. The caller shows it and changes nothing. A link records the version it uses, and moves up when a sealed answer names a higher one that this side speaks too (Q8).
- The caller sends with `redirect: "error"`, a deadline per request, and `https:` only, except to loopback (`localhost`, `127.0.0.1`, `[::1]`), where `http:` is allowed.

### 4.2 Sealed messages

```text
request  { "v": 1, "link": <16 bytes>, "salt": <32 random bytes>, "box": <ciphertext and tag> }
answer   { "v": 1, "salt": <32 random bytes>, "box": <ciphertext and tag> }

key   = HKDF-SHA256(ikm = link key, salt = salt, info = "mearman.peers/1 request" | "mearman.peers/1 answer", 32 bytes)
box   = AES-256-GCM(key, nonce = 12 zero bytes, plaintext = UTF-8 JSON, aad)
aad   = request: "1|request|" link
        answer:  "1|answer|" link "|" request salt
```

Binary fields are base64url without padding. Each salt gives a key of its own, so the fixed nonce is used once per key. The answer's associated data names the request's salt, so an answer fits one request.

### 4.3 Forming a link

The code is `pirp1.` followed by base64url of a JSON object: offer id (16 bytes), secret (32 random bytes), the public half of an X25519 pair that the receiver makes with the offer, addresses, the receiver's name, the limits, the days the link will last and the versions the receiver speaks, so the caller's administrator sees the terms before anything is sent (F7). The receiver keeps the offer id, the secret and the private half `e_r` (both in the vault, until the link is confirmed or ended, or the offer ends unused) and the offer's end.

```text
caller    e_c = new X25519 pair; records the redemption (offer id, secret, e_c, request salt) in the vault before sending
caller    { "v": 1, "offer": id, "salt", "box" }   sealed with HKDF(secret, salt, "mearman.peers/1 redeem")
                                                   { pub: e_c public, name: caller's name for itself }
receiver  opens it (proof that the sender knows the code); ikm = X25519(e_r, e_c) || secret
          link key = HKDF(ikm, salt = offer id, info = "mearman.peers/1 link" || e_c public || e_r public)
          link key into the vault first, then in one transaction: offer used, link recorded as waiting with its key's token,
          the exact answer kept until the link is confirmed or ended; only then the answer is sent
receiver  { "v": 1, "salt", "box" }                sealed with HKDF(ikm, salt, "mearman.peers/1 redeemed"), aad names the offer and the request's salt
                                                   { link id, receiver's name, terms }
caller    derives the same ikm from e_c and the public half in the code, so only the holder of e_r can have answered;
          keeps the link key in the vault, forgets the code and e_c, sends the sealed request `confirm`
receiver  on `confirm`, and on no other request: link in use; the kept answer, the secret and e_r forgotten
```

The same redemption, which is the very same message, gets the kept answer again until the link is confirmed or ended. Any other for a used offer is a stranger's (404). Both bodies are sealed whole, so names, limits and expiry are covered by the proof of the code (F3). The link's limits are the offer's: changing them before the redemption withdraws the offer.

### 4.4 Requests

| Request | Fields | Answer |
| --- | --- | --- |
| `confirm` | none | the link is in use |
| `start` | task, its name, links crossed, who asked, text | recorded, or refused |
| `input` | task, input, text | recorded, or refused |
| `stop` | task | recorded, or the outcome of a task that has no report: its refused start, or stopped on a full link (T22) |
| `reports` | the last report's number and id, how long to wait (at most 25 s) | reports after it, or from the first when none is named |
| `close` | why, when one side went back to older records | closed |

Every sealed answer also carries the link's limits and expiry as they are then, a number that grows with every change of them (so an older answer never replaces a newer one, L6), and the versions the receiver speaks (Q8).

Ids are UUID texts made by the caller, and the first input's id is its task's. A stop needs none of its own: a task has one stop, the first one is recorded and any other is a repeat of it (T7). A text is at most 128 KiB, an answer in a report at most 256 KiB, a page of reports at most 512 KiB. All three are measured as the UTF-8 bytes of their JSON, because that is what travels: so every text, answer and page within its limit fits into a sealed message of at most 1 MiB, and a page has room for any one report. A refusal has a code. For now, and not recorded: `busy`, `unavailable`, `waiting` (F6). For good, and recorded against the id of a start or an input: `expired`, `not_allowed`, `ended`, `too_many_links`, `invalid`. For good and not recorded: `full` (Q7), `conflict` (Q4), `unknown_task` (L5), and the two that are the only answer an ended link gives, sealed like any other: `revoked` (L7), and `gone_back` when one side went back to older records (R2).

Each report carries its number in the link's list and a random id. `reports` names both of the last report the caller holds, and neither while it holds none. When the list has another id at that number, or ends before it, one of the two went back to older records: the answer is `gone_back`, and both end the link (R2).

The kinds of report: `accepted`; `ended`, with the answer and whether it is cut, or that there was none; `failed`, with one of four reasons, and `stopped`, by whom, both with the inputs cut short and dropped and the number of tasks handed on that are still open; `handed-on-settled`, with the number that was never confirmed (T12, T19).

## 5. Receiver

**Store** (`src/receiver/store.ts`, a `local` of the plugin): `incoming` (link, its person, name, limits, expiry, state, vault tokens, offer, last asked), `tasks`, `inputs`, `reports`. Each method is one transaction; the pure rules are in `src/core/receiver-task.ts`, which takes a task's rows and an event and gives the new rows and reports.

**Lane** (`src/receiver/lane.ts`): one worker per task that has not ended or still owes its last report about handed-on work (T19), started from the store when the plugin goes live and when a task is recorded. It takes the next step the rows ask for and records it:

1. Record that the task is making a session before calling `makeWorkspace` with `SessionWorkspace` in the link's place, then record the resulting session id. The server itself makes it and names the person who made the offer as its maker. Whether that person may start sessions there was decided when the start was recorded and is not asked again (L3). On restart, consider an unrecorded session for removal only if its place and temporary suffix match a recorded creation intent. Log and skip a candidate Pi cannot remove. Strip only the recorded task's own suffix once its session id is known.
2. Look whether somebody who is neither this plugin nor a helper of the session has written since the last look (T21). Nothing is placed while an input before it has not ended (T4), or once a stop is recorded (T18). Record "placing" for the next input with the time of the newest answer so far, then `SessionControl.send` with the text in its marked block (V3), the recorded conversation, a fixed author and the input's id as `requestId`. The same call after a crash is how the session is asked whether it has the input (T8): Pi takes a request id once and answers a repeat from its record. When the session has no answer to give, the task fails as `unclear`. Somebody can write between the look and the sending. The next look then finds it, and the task ends as if it had been found before, with the input cut short.
3. Wait for the session to come to rest: its row's summary in the place's `children` (`run`, `busy`, which counts its helpers, `answeredAt`), no task that it or any helper of it handed on still at work (Waiting, Running or Stopping here, or with an input that has no outcome yet), and no outcome of such a task still waiting to be told to whoever handed it on, the session's agent or a helper's (T5). This takes three looks: at the open work and the waiting outcomes, at the session, and at the first two again. It counts only if the last look finds what the first did, because an outcome that went in meanwhile sets the agent to work again, and an agent that came to rest meanwhile may have handed on more. Then `SessionControl.answer`, which gives each answer with its author, and one more look for writing by somebody else before anything is recorded, so that an answer to somebody else is never reported (T16). A stop that this plugin did not ask for, an archiving, a removal, or writing by somebody else ends the task here as well. Pi says that a session was stopped and not by whom, and the rule does not need to know (T21). After writing, the session and its helpers go on and only the tasks handed on are stopped. After the other three everything is.
4. Record the outcome and its report in one transaction.
5. When a stop is recorded, and when the task fails: `SessionControl.stop` for the session and its helpers until all are at rest, and a stop asked for of every task they handed on that has not ended. Then record the end with its report, which names the inputs cut short and dropped and the number of tasks handed on that are still open. One last report says for how many of those their own end, or that of anything below them, was never confirmed (T19).

A `start` or an `input` is decided in the transaction that records it: the link's state, its expiry, whether the offering person may still start sessions in the place, the limits, the links crossed, and the 10,000 records a link holds (L3 to L7, C3, Q7). The receiver latches expiry when a start, follow-up, sweep or onward permission check finds it met. Only a change to the expiry clears the latch (L6).

**Long poll**: `reports` waits until the store holds a report for its link after the one named, or any at all when none is named, or until the time asked. When the link ends, it gets the answer of an ended link at once. Any other change of the link leaves it waiting. One per link: a newer one answers the older at once with nothing new.

**Ends**: revoke, close, a removed place or thing, a link never confirmed and a restore go through one function, so each stops the tasks the same way. So does a link whose version this server no longer speaks, when the plugin goes live (Q8). A person who loses the place ends nothing: new work is refused (L3). A revoked link's record keeps its key for the one answer it still gives. Removing the link from a place that still exists retires its route and key (L7). Task records are removed as soon as their local stops are recorded. When the place itself is removed, the receiver retains the sealed key and records for 30 days, and an outgoing link that is closing goes on closing from its record for as long (L10).

**Restored store**: each of the two stores, the receiver's and the caller's, holds a random name of its own and a count that every transaction raises, and checks itself, since every link is held by exactly one of them and Pi allows no transaction across both. A file for each store in the server's data folder holds both, and is replaced after each transaction and before anything that rests on it is sent, answered or placed. One writer does this, in the order of the counts, so the file never goes back. Pi's backup carries stores and not that file. When at a start the store's count is below the file's, the names differ, or the file is missing while the store holds a count, the store was put back. The ends of all links and a new name and count are one transaction, so a crash leaves the store either as it was put back or wholly dealt with. A crash after it and before the file is replaced looks like another restore at the next start, which finds no link left to end. A count above the file's is a crash between the two writes, and nothing rested on it yet. After a restore, before the route or any loop starts, every link is ended: incoming ones as revoked and outgoing ones as closing, with their open tasks Lost, every offer is withdrawn, and the name and the count are made new (R1). The closings are sent by the loops afterwards. Pi lets a session go on by itself after a restart, so the plugin's part in each session's worker holds that (`ready`, which Pi waits for before work resumes) until the server has made this check, and the sessions of a link that ended this way are stopped first. Pi waits ten seconds for that and then goes on, so it is not the guarantee. That is a hook before every tool call of a task's session (`beforeTool`), which lets none through until the server has said that the link is still there. Without tools a session changes nothing. Whoever puts back a whole machine removes the file first, which has the same effect (section 11 of the design).

## 6. Caller

**Store** (`src/caller/store.ts`): `outgoing`, `tasks`, `inputs`, `stops`, `reports` with whether each was delivered. Pure rules in `src/core/caller-task.ts`.

**Forming** (`src/caller/redeem.ts`): the redemption with its key pair goes to the vault and the store before it is sent, and is repeated for at most twenty minutes. The link's key is stored, then that `confirm` is about to be sent, and only then is it sent, which is then repeated until it is answered (F5, F6). When the link's place goes before that second record, the forming just ends. From it on the link is closed at the receiver like any other (L10).

**Asking**: a start, a follow-up or a stop is refused or recorded with its id in one transaction, before the network is touched: the right to use the link and its switch for agents (neither for a session's stop of what it handed over, nor the right for a stop by somebody who manages the link, L9), the size of the text, that an agent's session started the task, and the sessions a task has reached (L9, Q7, C1).

**Sender** and **follower** (`src/caller/link.ts`): one loop each per usable link, started when the plugin goes live. The sender delivers what is recorded and not confirmed, in order per task and one input at a time (T4), and a stop until the end of its task is known, also when it was confirmed (T9), with `src/core/backoff.ts`. Once a stop is asked for, nothing of that task is sent but the stop (T9). The follower keeps one `reports` request open while a task of the link has not ended or a last report about handed-on work is still to come (T14), and records each page with its last report in one transaction. That a task failed or was stopped, and what became of its accepted inputs, comes from the reports alone. A refusal for good, and the two answers to a stop that carry an outcome, settle what they name at once and are told to the asker the same way (T4, T22). Two cases are different: the refusal `ended` of a start whose stop is recorded here means that the stop came first, settles nothing and waits for the stop's report (T18), and a stop answered with an outcome though the receiver had confirmed the task shows that one side went back, and ends the link (R2). A report about something this side never recorded, one that tells of work on something the receiver had refused for good, `unknown_task` for something the receiver had confirmed, and `gone_back` end the link (R2). An answer that does not open under the link's key changes only what the link shows about being reached (Q6). Answers are read up to a limit of 1 MiB and cut off past it (Q7).

**Delivery** (`src/caller/deliver.ts`): a report for a session goes in with `SessionControl.send`, its id as `requestId`, as the plugin's own entry kind, so the transcript draws it with its origin and the agent reads it inside a marked block. Right before that, two things are looked at: whether whoever asked may still see the link's tasks, and, in a session of a received task or a helper of one, whether an input of that task is being worked on. If not, it stays with the task (T15). For a received task this look is a step in the receiver's store: it takes the input for a delivery, which succeeds only while the input is being worked on. The end of an input is not recorded while it is taken, nor when it was taken since the lane's first look. So when an end and a delivery meet, one of them comes first and the other sees it. After a crash an input that is still taken is given free once the session has said whether the report is there, or cannot say, or is gone. When it cannot be told after a crash whether it went in, it is not sent again and the task's list says so (T15).

**No chaining**: the server keeps a table of the sessions a received task has reached (C1): the task's own session, and every session that a reached one wrote to, which includes one it made and gave its first text. It learns this from the asking session's own transcript: every input there names its author, and an input by another session's agent names that session. Before it records an ask the server reads the inputs it has not looked at yet, in the session that asks and, from there, in the sessions that wrote to it. An agent can act only on what is in its transcript, so no message can reach it unseen. A writer that is gone and has no row gets one of an unknown task when the server had received a task before that writing. For this the server keeps the time of the first task it ever received, also when nothing of that task is left. C3 never applies to such a row. A row says by which task, or that the task is not known, and in which of the two ways as far as that is known, and a session can have several. A session reached through another one gets a row for each of that one's tasks, the unknown one included. Before recording a task the caller's server looks the asking session up there. A session with a row is refused. The exception is a task's session or helper whose rows all name that task and never a session outside these, while the task has not ended and its link allows onward delegation and has neither expired nor ended: it sends the task's count plus one (C3). That a task's agents made a session gives it no row, only writing to it does. This is decided when the work is asked for, in the transaction that records it.

## 7. Agents and people

Tools, each behind its switch, for the main conversation: `links` (the links in reach, their state), `start({ link, text, name? })`, `send({ task, text })`, `stop({ task })`, `tasks({ link? })`. A task's id derives from the tool call's id, so a call run again after a restart is the same task, and the same holds for a follow-up. A stop names its task, which has only one (T10). A session can use only tasks it started. `start` answers at once; the answer arrives as a message.

People: a Settings part per link kind (offer and its code once, enter a code, limits, expiry, state, revoke or close), and a view with the link's tasks, where people with Use can hand over, follow up and stop, and whoever manages the link can stop.

## 8. Finding servers

`src/discovery/` gives a registry of sources, each `{ name, search(ctx): candidates }`, asked only while a person has the search open. A candidate is a name, an address, a source. Sources: mDNS (`_pi-peers._tcp`), `tailscale status --json`, Radius's list of Pis. `GET /x/mearman.peers/hello` answers the protocol versions and the chosen name only when an owner turned announcing on, else 404 (D3). Choosing a candidate fills in an address and sends nothing (D4).

## 9. Checks

- **Unit**: every pure module in `src/core/`, with fixed vectors for the seal and the pairing, and property tests that run random sequences of events, crashes, repeats and reorderings through both state machines and check T8, T11, T13, T18 and R2.
- **Server**: each store, route and lane on Pi's `testServer`, with crash points forced between every two recorded steps.
- **Page**: component tests in Chromium for the Settings parts.
- **End to end** (`npm run e2e`): two Pi Roam processes from the installed package, each with its own folder and port and the plugin installed by `pi-roam plugin install`, a scripted model on loopback, and a proxy between them that can drop an answer after the request reached the other side.
- **CI** on GitHub's runners: format, types, `pi-roam plugin check`, unit, server, page, end to end. A change merges only when all are green.
