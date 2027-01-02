# Work items

The [plan](plan.md) cut into pieces that can each be built, checked and merged alone. Each is a GitHub issue of the same id. `depends` are the items whose code or decision it needs. `implements` names the design's requirements it must meet, and its tests cite them. Nothing is installed by anybody before W29, so an item may rest on one that is merged after it as long as W29 waits for both. `care` says what kind of work it is: `routine`, or `deep` where a mistake costs security or runs work twice.

## M1 Foundation

### W1 Repository skeleton and checks
depends: -
implements: -
care: routine
verify: `npm run check`, `npm test` and `npm run test:page` pass in CI on Node 26.15.1
The package, manifest, three empty facets, lint rule for `src/core/`, formatting, and a CI workflow with one job per kind of check.

### W2 Two real servers in a test
depends: W1
implements: -
care: routine
verify: `npm run e2e` starts two servers with the plugin installed and both answer, in CI
`e2e/`: starts and stops Pi Roam processes from the installed package on free ports with folders of their own, a scripted model on loopback that can hold an answer, a proxy that can drop, delay or cut an answer, a way to run code as the server's owner, and `kill -9` with a restart.

## M2 Protocol

### W3 Codes, addresses and bytes
depends: W1
implements: F2 Q9
care: routine
verify: unit tests, including every refused form of address and code
`src/core/bytes.ts`, `src/core/code.ts`, `src/core/address.ts`.

### W4 Sealed messages
depends: W3
implements: Q1 Q5
care: deep
verify: fixed vectors, and a test per altered field showing the message is refused
`src/core/seal.ts` as in the plan, section 4.2.

### W5 Forming a key from a code
depends: W4
implements: F3 F4 F5
care: deep
verify: fixed vectors, a repeat gets the same answer, another redemption is refused, a recorded exchange plus the code does not give the key
`src/core/pairing.ts` as in the plan, section 4.3.

### W6 Requests and answers
depends: W3
implements: Q4 Q7 Q8 T17
care: routine
verify: unit tests for every field's bound and for unknown versions
`src/core/wire.ts`: schemas and types of section 4.4, one definition each.

### W7 The receiver's task rules
depends: W6
implements: T1 T2 T3 T4 T5 T7 T8 T12 T18 T21 T22
care: deep
verify: a table test per state and event
`src/core/receiver-task.ts`: pure, rows and an event in, rows and reports out.

### W8 The caller's task rules
depends: W6
implements: T2 T4 T6 T9 T11 T13 T20 Q6
care: deep
verify: a table test per state and event
`src/core/caller-task.ts` and `src/core/backoff.ts`: pure.

### W9 Both sides under every disturbance
depends: W7 W8
implements: T8 T11 T13 T18 T20 T22 Q3 R2
care: deep
verify: random runs with crashes, repeats, losses, reordering and unnoticed restores hold every listed requirement, and each rule broken on purpose makes a run fail
`test/simulation.test.ts`: both rule sets joined by a simulated network and a simulated session.

## M3 Links

### W10 Kinds, rights and words
depends: W1
implements: L9 V2
care: routine
verify: server tests of each tick for an administrator, a participant, a viewer, an agent and an outsider
`src/contract.ts`, `src/messages.ts` and the three kinds registered with stores still empty.

### W11 Offers and links on the receiver
depends: W5 W6 W10
implements: L2 L4 F1 F2 F5 F6 F7 V5 Q5 Q7
care: deep
verify: server tests of the route with a hand-made client, including two redemptions at once and a crash before and after the commit
`src/receiver/store.ts` (links), `src/receiver/route.ts`, `src/receiver/offer.ts`.

### W12 Redeeming and calling on the caller
depends: W5 W6 W10
implements: F3 F5 F6 F7 Q1 Q2 Q6 Q9 V5
care: deep
verify: server tests against a scripted receiver that loses, alters, delays and redirects answers
`src/caller/store.ts` (links), `src/caller/client.ts`, `src/caller/redeem.ts`.

### W13 Limits, expiry and every end of a link
depends: W11 W12
implements: L4 L5 L6 L7 L8 L10
care: deep
verify: server tests per end: revoke, close while unreachable, expiry, the place or thing removed
One function per side through which a link ends.

### W14 Two servers form and end a link
depends: W2 W13
implements: L1 F1 F5 L7 L8
care: routine
verify: `npm run e2e` forms a link, survives a lost answer to the redemption, and revokes it from one side and closes it from the other

## M4 Tasks

### W15 A task's session
depends: W10
implements: T1 T5 T16 T19 T21 V1
care: deep
verify: tests on Pi's test server with a scripted model: answer, error, silence, a person writing in, a person's stop, archive, removal
`src/receiver/session.ts`: make, place an input, know when it came to rest and with what, stop, remove an empty one.

### W16 The receiver works through its tasks
depends: W7 W11 W15
implements: T3 T4 T7 T8 T12 T18 T19 T22 L3 L5 V3
care: deep
verify: server tests with a stop of the process forced between every two recorded steps, and with the offering person losing the place
`src/receiver/store.ts` (tasks, inputs, reports), `src/receiver/lane.ts`, the `start`, `input`, `stop` and `reports` requests. It checks the link's state, limits and expiry as W11 records them, and with every start and follow-up the offering person's right to start sessions there (L3). What changes them is W13's.

### W17 The caller sends and follows
depends: W8 W12
implements: T6 T9 T11 T13 T14 T20 Q6
care: deep
verify: server tests against a scripted receiver with the same forced stops
`src/caller/store.ts` (tasks, inputs, stops, reports), `src/caller/link.ts`.

### W18 Answers reach who asked
depends: W16 W17
implements: T15 V3
care: routine
verify: server test that a session gets each report once across a forced restart, and a page test of the entry
`src/caller/deliver.ts`, the entry kind and its renderer.

### W19 The agents' tools
depends: W17
implements: T10 L9 V3
care: routine
verify: harness tests with a scripted agent for each tool, each switch off, and a tool call run again after a restart
`src/tools/`, `src/worker.ts`.

### W20 Links do not chain
depends: W13 W16 W17
implements: C1 C2 C3 T19
care: deep
verify: server tests with a session made by a task's agents and one messaged by them, at two removes, with and without the permission
The check before a task is recorded, and stopping onward tasks.

### W21 Two servers hand over, follow up and stop
depends: W14 W16 W18 W19
implements: T1 T4 T14 T20
care: routine
verify: `npm run e2e` in which an agent on one server hands a task to the other, gets the answer, follows up, and stops a running one

### W22 Two servers through crashes and losses
depends: W20 W21
implements: T8 T13 T18 T20 L7 Q3
care: deep
verify: `npm run e2e` with `kill -9` of either server in the middle of a task, an answer dropped after the receiver recorded the task, a stop before its start, and a revoke during a task, counting inputs in the session each time

## M5 People

### W23 Settings of a link into this server
depends: W13
implements: F1 F7 L4 L6 L7 C4 V2
care: routine
verify: page tests: make an offer, see the code once, change limits, revoke, and take an ended link off the list
`src/page/incoming.tsx`.

### W24 Settings of a link to another server
depends: W13
implements: F7 L8 Q2 V2
care: routine
verify: page tests: enter a code, see the limits, change addresses, close, and every state's words
`src/page/outgoing.tsx`.

### W25 The list of a link's tasks
depends: W16 W17
implements: V1 V4 T20 L9
care: routine
verify: page tests on both sides, including a stop not yet confirmed, and a person handing over a task
`src/page/tasks.tsx`.

### W26 Guides
depends: W23 W24
implements: C4
care: routine
verify: each command in the guides is run by a test or marked as needing an account
README, `docs/` pages for a tailnet, a local network and Radius, and the accepted limits in plain words.

## M6 Hardening

### W27 A server restored from a backup
depends: W13 W16 W17
implements: R1 R2
care: deep
verify: server tests that open a copied older store beside a newer peer, with and without the mark
Recognises a restored store by a mark kept outside it, and ends its links.

### W28 Security review
depends: W20 W22 W23 W24 W25 W27
implements: Q1 Q5 Q7 L5 V5
care: deep
verify: a written review by a model that wrote none of the code, each finding fixed with a test or answered in decisions.md
Codes and keys in logs, errors, lists and agent-readable places; strangers' answers; sizes; rights.

### W29 Installed as people install it
depends: W22 W25 W26 W27 W28
implements: -
care: routine
verify: the end to end run installs the plugin from the repository's address, and a version is tagged with its changelog

## M7 Finding servers

### W30 Sources, the search and the greeting
depends: W24
implements: D1 D2 D3 D4 D5
care: routine
verify: page and server tests with a scripted source, a failing source, and announcing off and on
`src/discovery/index.ts`, the `hello` route, the search in the outgoing link's Settings.

### W31 Servers on the local network
depends: W30
implements: D2 D3 D5
care: routine
verify: tests against a scripted multicast socket, and two processes finding each other on loopback where the system allows it

### W32 Servers on a tailnet
depends: W30
implements: D2 D5
care: routine
verify: tests against recorded output of `tailscale status --json`, its absence and its failure

### W33 Servers Radius lists
depends: W30
implements: D2 D5
care: routine
verify: tests against a scripted Radius listing, signed out, and refused

## M8 The pi terminal agent (deferred)

### W34 pi hands work to a Pi Roam server
depends: W28
implements: L1 T6 T9 T13 T15
care: deep
verify: an end to end run with `pi` as caller
An extension for `pi` over `src/core/`, with a store of its own, the same tools, and delivery into the session that asked.

### W35 pi receives work
depends: W34
implements: L3 L7 T7 T8 T19
care: deep
verify: an end to end run with `pi` as receiver, including a restart
A long-running process around `pi`'s SDK that serves the route, keeps the records, makes one session per task and is bound to one folder as its place.

### W36 Setting up links for pi from a terminal
depends: W34 W35
implements: F1 F2 F7
care: routine
verify: command tests for offering, entering a code, listing and ending
