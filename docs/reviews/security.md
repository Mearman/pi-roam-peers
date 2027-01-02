# Security review

The security review for https://github.com/Mearman/pi-roam-peers/issues/36 runs in passes. Each pass names the commit it read, the model that read it and what it found. Each finding is fixed by its own pull request, with a failing test written first, or answered by an entry in `docs/decisions.md`. A final pass reads one commit once every fix has merged.

## Pass 1

Commit: `a527020595e2aeb8ce6b600adb25903b5855fa74`. Model: claude-opus-5-5 (high effort). Read-only: no builds, tests or changes. The review was written by a model family other than the one that built the code.

At that commit main did not compile (`inputNoticeId` exported twice in `core/caller-task.ts`). https://github.com/Mearman/pi-roam-peers/pull/93 removed the duplicate. The cause was two pull requests merged green on bases that had since moved; the merge gate now refuses a head that its base has moved past.

Restore detection (R1 and R2, https://github.com/Mearman/pi-roam-peers/issues/35) had no code at that commit, so a revoked link could work again after a store restore (L7). Detecting a restore is that issue's work, so it is not repeated below.

The Breaks column names requirement ids from [the design](../design.md).

| Id | Severity | Finding | Breaks | Tracked in |
| --- | --- | --- | --- | --- |
| S1 | medium | Queued follow-ups make the receiver reload every input text on each lane poll, so reads grow with the queue | Q7 | https://github.com/Mearman/pi-roam-peers/issues/94 |
| S2 | medium | The chaining check recurses without a memo, exponential in sessions, synchronously inside the commit check | C1, Q7 | https://github.com/Mearman/pi-roam-peers/issues/95 |
| S3 | medium | A session named like a stray, with a transcript and no task record, makes lane recovery throw and every link hang | T1, availability | https://github.com/Mearman/pi-roam-peers/issues/96 |
| S4 | medium | Nothing on the repository requires checks to pass on an up-to-date head before merging, and installs track the default branch | CI | see below |
| S5 | low | The caller's task name and claimed name reach the receiver's session name and sender block unmarked | T1, V2, V3 | https://github.com/Mearman/pi-roam-peers/issues/96 |
| S6 | low | After a failed recovery every stranger's message reruns a full scan | Q7 | https://github.com/Mearman/pi-roam-peers/issues/94 |
| S7 | low | Expiry is latched only by a start or input, so a clock set back revives the link | L6, C3 | https://github.com/Mearman/pi-roam-peers/issues/97 |
| S8 | low | Removing an ended link keeps its key sealed for 30 days while its place still exists | L7, V5 | https://github.com/Mearman/pi-roam-peers/issues/97 |
| S9 | low | The transcript entry renders the other server's text as Markdown with live links | V3 | https://github.com/Mearman/pi-roam-peers/issues/98 |
| S10 | low | The marked block's closing tag can be imitated with format or fullwidth characters | V3 | https://github.com/Mearman/pi-roam-peers/issues/98 |
| S11 | low | A replayed old `reports` request supersedes the live poll and moves "last asked" | Q3 | https://github.com/Mearman/pi-roam-peers/issues/97 |

S4: the duplicate export is fixed (https://github.com/Mearman/pi-roam-peers/pull/93) and the merge tooling used for this repository refuses a head its base has moved past. A ruleset on the default branch requiring the `ci-ok` check on an up-to-date head is a repository setting, which the owner applies; making the README's install line name a released version, so a server never installs whatever is on the default branch, is part of https://github.com/Mearman/pi-roam-peers/issues/37.

### Checked and sound

The pass found these held at that commit: pairing codes never stored, refused with fixed text and zeroed after reading; argument errors name only bounds; link keys and redemption state only in Pi's vault, with tables holding tokens and ciphertext; no secret in kind states, lists, tool cards or answers; strangers, unknown links, wrong keys and used offers all get identical bytes; work before authentication is one indexed lookup and one AES-GCM open; Pi's body reader refuses oversized bodies before reading; X25519, HKDF-SHA256 and AES-256-GCM with per-message keys, AAD binding version, direction, id and salt, low-order keys refused, and the link key binding both public keys and the offer id; exact envelope parsing; no downgrade; outbound requests limited to https or loopback http with no redirects or credentials; every size bound checked on both sides; rights per kind and per tool as the design states; receiver state decided and recorded in one transaction, with stops serialised against placement; the caller records an ask before sending; the chaining verdict follows agent writers and is rechecked at commit; link-scoped ids; ended links answer "revoked"; handed-over text reaches agents in marked blocks; CI actions pinned to commits, read-only tokens, no `pull_request_target`, installs with scripts off and a 7-day Dependabot cooldown for npm; one pinned runtime dependency.

## Final pass

Commit: `ed2830ecfb11b7539c3470aeeb104b113a17509f`, with the release workflow and install tests from https://github.com/Mearman/pi-roam-peers/pull/116 read as a diff on top. Model: claude-opus-5-5 (high effort), a family other than the builders'. Read-only; the verdicts on whether a test would fail without its fix come from reading what each test asserts.

### Pass 1's findings at that commit

S1, S2, S3, S5, S6, S7, S8, S9 and S10 are closed by their fixes, and each fix's test asserts the behaviour the finding broke. S11 is answered in `docs/decisions.md`. S4 is open: the default branch has no ruleset and no branch protection, which is a repository setting the owner applies.

### New findings

| Id | Severity | Finding | Breaks | Tracked in |
| --- | --- | --- | --- | --- |
| F1 | low to medium | The receiver's rest loop rescans every session on the server and the whole task transcript for helpers every 100 ms per working task | Q7's purpose | https://github.com/Mearman/pi-roam-peers/issues/118 |
| F2 | low | The search greets every found address before anyone chooses it, and a LAN announcement can point at loopback or private addresses or crowd out real entries | D4 | https://github.com/Mearman/pi-roam-peers/issues/120 |
| F3 | low | One failed write of a mark file blocks every later store transaction until restart | L7, T19 | https://github.com/Mearman/pi-roam-peers/issues/119 |
| F4 | low | Helpers of a restored task are neither blocked nor stopped at startup | R1, T19 | https://github.com/Mearman/pi-roam-peers/issues/119 |
| F5 | low | A commit lost on power loss puts a store behind its mark, so every link ends; correct, but not documented | documentation | https://github.com/Mearman/pi-roam-peers/issues/121 |
| F6 | informational | U+226E decomposes to `<` under NFD or NFKD and is not escaped | V3 | https://github.com/Mearman/pi-roam-peers/issues/120 |
| F7 | low | An onward-work check over its input budget rereads the transcript on every ask | evidence budget | https://github.com/Mearman/pi-roam-peers/issues/118 |
| F8 | nit | The one-time reordering of old notices writes without advancing the mark | R1 | https://github.com/Mearman/pi-roam-peers/issues/119 |
| P1 | low to medium | A `v*` tag pushed on any commit publishes it to npm | supply chain | https://github.com/Mearman/pi-roam-peers/issues/121 |
| P2 | low | The npm package ships no lockfile, so its transitive dependency resolves at install time | supply chain | https://github.com/Mearman/pi-roam-peers/issues/121 |
| P3 | low | The e2e job tests the pull request head instead of the merged tree | CI | https://github.com/Mearman/pi-roam-peers/issues/121 |

### Checked and sound

Restore detection: each store compares its own name and count with a mark file outside it, written with owner-only permissions and synced before rename; the route, the lane, tools and the outgoing sender all wait for startup; both stores record their ends before either mark advances. Restore notices reach only their addressees, which Pi enforces on reading and admission. Migrations never clear an ended link and forget sealed rows only where L7 allows. The route answers unknown links, wrong keys and expired sealed rows as a stranger. Expiry latches from the sweep, requests and the chain check. Placement rechecks intent and stop together, so a stop wins. The mDNS reader bounds packet size, record count, label and name length and compression jumps, and requires the TXT origin to match the SRV record. Announcing is off by default and carries only the owner's chosen name, the HTTPS origin and the versions. The greeting sends no credentials, follows no redirects and caps its body; names are stripped of control and bidi characters. The tailnet source runs without a shell, with a timeout and an output cap, and never shows raw output. The Radius source sends its bearer only to the configured gateway and lists names only. CI actions are pinned, tokens are read-only, installs run without scripts, both Dependabot ecosystems have a 7-day cooldown, and the one new runtime dependency is pinned with integrity hashes and no install scripts. In the release workflow the tag name reaches scripts only through the environment and must equal the package version, permissions are per job, the publish job runs no dependency code, and reruns are safe.
