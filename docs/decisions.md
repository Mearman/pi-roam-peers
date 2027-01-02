# Decisions

Each entry is a choice made while designing or building, with its reason and what would reopen it. The design's requirement ids (L1, Q3, T7, ...) are in [design.md](design.md).

## Shape

### Installed on both servers

Pi Roam has no server-to-server layer. A plugin's server code can serve its own HTTP routes, start sessions, send them inputs and stop them, so a plugin on each side gives both ends of a link without a change to Pi. Reopen if Pi ships a linking layer of its own.

### Pi Roam first, the `pi` terminal agent planned and deferred

The design holds for both, and the protocol, the state machines and the records are written without any import of Pi Roam, so `pi` can use them later. `pi` has another extension system and no server that stays up: sending work needs an extension, and receiving work needs a long-running process around `pi`'s SDK. Both are planned as issues and not built yet. Taken up when the Pi Roam plugin has run between two real servers and somebody wants `pi` at one end.

### Its own routes, not Pi's page connection

Pi's page connection signs its user in as a whole person. A link has to be narrower than any person (L5), so the plugin never uses that connection or a Pi sign-in, and authenticates requests itself on public routes of its own.

### Requests and long polling, not a socket

Every request is a read or repeatable by id (Q3), so a dropped connection is repaired by asking again. A socket would need the same records for recovery and add a second state to keep right. A read that waits for the next report gives T13 without an interval. Reopen if many idle links make the waiting requests a measurable cost.

### Radius lists names for use with a direct address

In the installed `@earendil-works/pi-roam` 1.12.0, `plugins/radius/remote-link.ts` lines 371–381 dispatch forward channels before the page principal check. The page path uses `#markOf` (lines 508–520) and refuses an unsigned-in request to `/x/mearman.peers/v1` with 1008. The separate public forward path calls `forwardRoute` (lines 416–432). In `plugins/radius/remote-forward.ts` lines 54–55 and 69–80, a destination port equal to Pi's own port gets the unknown-forward HTTP 404, including for a public forward. The peer route never receives the request. [Page dispatch](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-link.ts#L371-L381), [page principal](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-link.ts#L508-L520), [forward dispatch](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-link.ts#L416-L432), [forward routing](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-forward.ts#L54-L80).

Discovery shows only names labelled Radius and unverified (D2, D5). The caller uses a reachable direct address and the receiver's offer code. Native Radius carriage would need a Pi API that exposes selected public plugin routes to unsigned-in server requests through the relay, with the peer protocol still authenticating its own messages. Reopen when Pi exposes such an API. [Pi API gap](https://github.com/Mearman/pi-roam-peers/issues/106)

## Security

### Sealed messages instead of a bearer token

One carrier Pi supports can read and impersonate, and a bearer token sent to a wrong address is a token lost. So no secret is ever sent: each message is encrypted and authenticated with a key the two servers made together, and the offer code only proves itself (F3, Q1). The cost is that the receiver keeps the key itself, not a hash of it. Both sides keep it in Pi's vault.

### The code names the receiver's key

A code is copied through chats and clipboards, so it can leak. If it alone were enough to seal the receiver's answer, whoever holds it could pose as the receiver to a caller that still repeats its redemption. With the public half of a key pair made for the offer in the code, a leaked code lets somebody try to redeem it, once and in sight of the receiver's administrator, and nothing else. It costs 32 bytes in the code.

### Standard primitives from Node, no new dependency

Key agreement, key derivation and authenticated encryption come from `node:crypto`. The construction is small, described in the plan, reviewed on its own and tested against fixed vectors.

### No replay table and no clock in the protocol

Replay protection by time needs clocks that agree, and a table of seen messages needs pruning. Task inputs and one-time operations keep their existing receipts and state for the life of the link (Q3, T6).

A repeated authenticated report request can supersede a waiting long poll, update the last authenticated request time, or record an end reply for a revoked link. The time describes what the receiver saw, and the end reply records what the receiver prepared. Neither establishes that the caller is active or received the reply. A carrier can already delay or drop requests and replies ([accepted limits](design.md#11-accepted-limits)). Reopen if a receiving-side action needs proof that the caller is active or received an answer.

### No forward secrecy after the link is formed

A stolen stored key opens recorded traffic of that link. Rotating keys would need a step that survives a lost answer and a restored backup on either side. Transport encryption covers everybody but the carrier. Reopen if links live much longer than the limit in L4.

### Expiry stops new work, not control

Refusing everything at expiry would leave a caller unable to stop or read what it started. Revoking is the act that cuts everything (L6, L7).

### Chaining checks have an evidence budget

A new agent start or follow-up is refused with `not_allowed` if its session and the sessions that wrote to it have more than 10,000 transcript inputs in total, or if recording all report ancestry would examine more than 100,000 task-to-recipient transfers. The input limit covers one link's full allowance of starts and follow-ups. The second limit bounds the work of recording each origin when many tasks reach the same sessions. Refusing the ask keeps an incomplete history from granting onward work (C1 to C3, Q7). Stops and retries of recorded asks can proceed without a new ancestry check. Reopen when Pi provides bounded provenance queries or legitimate delegation reaches these limits.

The scan saves the first input beyond the budget and its position before refusing. A later ask whose saved author graph already exceeds the limit is refused before any Pi entry pages are read.

## Tasks

### One session per task

It makes the answer, the failure and the stop of a task those of its session, and keeps one caller's tasks apart. Follow-ups go to the same session.

### Delegated work runs as the person who made the offer

Pi checks a session maker's rights when a session is made. Making the session in that person's name means a link can never do more than they can at that moment (L3), and it stops working when they lose the place.

### A restored server ends its links

After a restore the two sides remember different things, and nothing in the restored records tells a link revoked since from a live one, or an input that ran since from one that did not. Merging the two histories needs a rule for each kind of record and still leaves cases open. Forming a link again takes one code. Reopen if people restore often enough for that to matter.

### A restore is noticed by a count, not by a mark that stays the same

A random mark kept both in the store and beside it only shows that the file is gone. An older copy of the same store holds the same mark, so putting it back while the file stays would go unnoticed, and work done since would run again. A count raised by every transaction, with the file always brought up to it before anything leaves the server, shows any copy that is behind. It costs at most one small file write per transaction, and writes that come together are joined.

A failed flush is reported to the waiting calls and logged. The next store operation can flush the latest committed count. Ordering pending notices from before queue positions were introduced is a change and advances the count once.

### A restore stops helpers identified from their first input

Pi exposes the writer of a transcript input but no session maker. Restore uses the same first-input rule as a running task. A saved reach row identifies a candidate because a task can also send a later message to an existing session. Reach rows are saved when an agent asks for onward work, so restore also reads first inputs of live sessions to find helpers that never made an ask. Creating a session and leaving it without input gives it none of the restored task's work (C1).

### A person who writes in a task's session takes it over

Otherwise the agent's next answer to the caller could repeat what that person wrote, and nobody could say which answer belongs to whom. Allowing or refusing a step the agent asks about is not writing. The caller can start a new task.

### One input in the session at a time

Pi keeps a plugin's waiting input through a Stop and runs it next, so an input queued behind a run would start after the task was stopped. The receiver therefore keeps follow-ups in its own records and places one only when the session is idle. It also makes each answer belong to one input. The cost is that a follow-up cannot reach an agent in the middle of its work.

### Takeover checks follow the task transcript

The receiver keeps the task's last checked entry and its known helpers while the lane owns the task (Q7, T5, T21). It discovers helpers when it needs to classify a new writer, settle a task or stop its helpers. It reads only the first input of candidate sessions and caches that evidence separately from the queue that checks onward asks. Candidate sessions can have been made at or after the task's session, using the creation timestamps in Pi Roam 1.12's workspace ids where available. Following an input's writer still consults its own first input and the recorded task origins. Reopen when Pi exposes a session maker, an indexed creation query or reverse transcript provenance to server plugins.

### Receiver input bodies live apart from their state

Pi Roam 1.12 reads whole rows inside a transaction. The receiver keeps input text and reply bodies in a separate table so the lane can read the next pending phase and check delivery without loading text (Q7). A terminal report still reads the pending ids it must name. Placement reads one input body, and the details view reads the bodies on its page. Pi's table evolution updates one table at a time, so startup moves old bodies in batches, recording each body and clearing its old copy in the same transaction. Reopen if Pi supports transactional column projections and cross-table schema migrations.

### The public route waits for recovery to finish

Requests for a supported version receive the uniform stranger response until the background routine completes recovery (Q5, Q7). Pi retries a failed routine with backoff. HTTP traffic cannot start another recovery pass, and callers with established links can retry without recording an end.

### An empty session may be left by a crash

Pi 1.12 offers no way to make a workspace under a chosen id or attach immutable plugin metadata when it is made. Before making a session, the receiver records the task's creation intent. After a restart it considers only unrecorded sessions whose place and exact task-id suffix match an intent. A name alone can belong to an ordinary session. When a candidate has a transcript or Pi refuses removal, the receiver logs the refusal, preserves the session and continues starting the lane. The suffix is stripped only from a recorded session and only for its own task id. Reopen when Pi supports idempotent workspace creation or immutable metadata at creation.

### Handed-over titles and senders

The session name starts with `From another server via <local link name>`. An optional title appears as a quoted `(caller title: "<title>")`. This keeps the origin and the caller's choice visible even when the title has to be shortened to fit Pi's name limit. The plugin sender presented to the model and in the transcript uses the receiver's local link name, and the input itself retains its origin marker (T1, V2, V3).

### A model request in flight may be repeated by Pi

After a hard crash Pi resumes a session from its store and asks the model again for the step it was in. That was seen in a trial with a killed server: one input, one answer, two model requests. It is Pi's recovery of its own sessions, not a second delivery.

### Durable may replay a tool after its execution intent

The worker checks the restore state before a tool records its execution intent. On restart Pi’s Durable harness can replay a tool that already recorded its intent when both the intent and its current implementation declare `replay: "safe"`. Pi recommends this policy for reads and permits it for writes with their own idempotency key. A replayed read may run before the check and makes no change. A replayed Linked Pis start, follow-up or stop still reaches the outgoing store, which waits for the restore check before recording anything. After a restore, the ask is refused because the link has ended and no task request is sent.

## Delivery

### Escaping less-than signs in marked blocks

An agent reading a marked block needs a literal less-than sign to see an opening or closing marker. Escaping only apparent tags lets remote text imitate a marker after the reader removes Unicode format characters or normalises the text. U+226E (NOT LESS-THAN) decomposes into ASCII less-than and a combining mark, so removing marks after decomposition can expose a bracket. The formatter replaces every ASCII, fullwidth and small less-than sign and U+226E in the block's untrusted text with `&lt;`. This means `a < b` reaches the agent as `a &lt; b`, which is indistinguishable from `a &lt; b` in the original text.

### Local discovery advertises the public HTTPS endpoint

Q9 accepts HTTPS origins and reserves plain HTTP for loopback. The LAN service uses Pi's first configured HTTPS public address in its TXT record and the same host and port in its SRV record, with port 443 when the address omits it. It stays silent without that address and follows changes to it while announcing is enabled. Reopen if Pi serves HTTPS directly and exposes a separate LAN address.

`dns-packet` encodes the DNS-SD queries, replies and goodbyes using a maintained JavaScript codec with no installation hooks. A reader limited to PTR, SRV and TXT handles network input with explicit bounds on packet size, record count, name length and compression depth. Reopen if the codec offers equivalent per-packet bounds for decoding.

### Built against published Pi Roam 1.12

The source repository is ahead of the release, and a few helpers in its docs are not in the release. Only what `@earendil-works/pi-roam` 1.12.0 exports is used.

### Names

The repository and npm name are `pi-roam-peers`; the plugin's name inside Pi is `mearman.peers`. "Link" alone already means a sign-in or invite link in Pi, so people read "Linked Pi" and "peer".

### `ws` is overridden for development only

Pi Roam 1.12.0 pins `ws` 8.23.2, which has two advisories fixed in 8.23.4. The plugin's `package.json` overrides it to 8.23.4, so this repository's development and CI install the fixed version and `npm audit` is clean. A server that runs the plugin uses Pi Roam's own `ws`, which the plugin cannot change: that is fixed by a Pi Roam release that moves to 8.23.4, and the override goes once Pi Roam requires it.

### Each store checks itself for a restore

R1 has a server end every link it holds when its records were put back. The receiver's links and the caller's live in two stores, and Pi runs no transaction across two stores. Each store keeps its own mark and ends its own links in one transaction of its own. That is enough, because every link is held by exactly one store, and both checks run before anything is sent, answered or placed.

### Losing a store commit counts as a restore

Pi Roam 1.12 configures SQLite with WAL and `synchronous=NORMAL`. A commit can return before it survives power loss or an operating-system crash. If the store comes back behind its mark, R1 ends every link in that store because Linked Pis may already have acted on the lost records. Reopen when Pi gives plugins a commit that is durable on return. [SQLite's synchronous setting](https://sqlite.org/pragma.html#pragma_synchronous) ([archived copy](https://web.archive.org/web/20261221204220/https://www.sqlite.org/pragma.html#pragma_synchronous)).

### Releases run from tagged commits on main

The release workflow checks ancestry against `origin/main` before running CI or creating a release. The GitHub `npm` environment gates the job that receives an OIDC token, and npm's trusted-publisher configuration binds the token to that environment and `release.yml`. The `v*` tag ruleset restricts who can trigger the tag's copy of the workflow. Pull request CI checks the merge commit, including the npm tarball, and passes the pull request head to the Git install alone. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) ([archived copy](https://web.archive.org/web/20261217133330/https://docs.npmjs.com/trusted-publishers/)).

### The npm tarball carries the runtime lock

Pi Roam 1.12 unpacks the tarball before running npm in the plugin directory. npm omits `package-lock.json` from the published tarball and reads `npm-shrinkwrap.json` as the root lock after extraction. Release packaging generates that file from the development lock's runtime entries, preserving their versions and integrity hashes. The install test checks that the tarball contains the shrinkwrap and Pi installs the codec version from the source lock. [npm shrinkwrap file reference](https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/) ([archived copy](https://web.archive.org/web/20251116023119/https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/)).

### Every changed table definition gets a new version

Keep the definition of every existing table version and add an `evolveTable` step for each change. A changed JSON column schema also takes a new column version and a cell migration. The [definition snapshot test](../test/table-versions.test.ts) checks Pi's fingerprint for each version. Update the snapshot by adding the new version and test a restart with rows written under the previous definition. [Pi Roam's stored data guide](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/docs/data.md)

The upgrade supports the outgoing link table definition from before restore detection. Builds between restore detection and this fix wrote a different definition under the same version, and Pi accepts only one fingerprint per version. Those stores are unsupported because none of the intervening builds appeared in a tag or release. Reopen if someone reports a store created by one of those builds outside development.

## Discovery

### A greeting is part of browsing

In D4, trying an address means using it to form a link or to make a request on an existing link. Browsing can send an anonymous GET to the greeting route before anyone chooses a suggestion. It sends no credentials, follows no redirects and cannot verify a peer's identity. Choosing a suggestion still only fills in the address.

The LAN reader accepts HTTPS DNS names and rejects IP literals, `localhost` and names ending in `.localhost`. It accepts names that resolve to private addresses because legitimate LAN peers use them. Revisit this boundary if a greeting carries anything beyond the anonymous request.

The LAN reader supplies at most 48 distinct origins. The search greets up to eight addresses per source at once, with up to two seconds per greeting. A LAN search returns at most 32 addresses, with answering peers taking precedence over silent ones. A greeting still leaves the suggestion unverified.

### Tailnet suggestions use the peer's full DNS name

The Tailscale source uses the same DNS name for the display and the HTTPS origin. It reads one local status snapshot during a search and passes only candidate names and origins to the shared search. A missing command, a stopped or unavailable local service, and a client that needs sign-in each have their own line. Other CLI failures use the generic source failure so unexpected output can never become a message. Reopen if Tailscale publishes a stable structured error for service availability or a way to list peers serving HTTPS.
