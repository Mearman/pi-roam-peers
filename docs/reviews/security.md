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
