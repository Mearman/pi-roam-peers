# Link limits and recovery

Link limits control which work a receiving Pi accepts. Choose the receiving project and the people who run it as carefully as you choose which work to send.

- The receiver's operator can see everything a task does. Send only work you trust that operator to handle.
- A task uses the tools and access of its receiving project. Incoming text can try to direct the receiving agent, and an answer can try to direct the calling agent. Treat both as text from another server. For a hard boundary, use a dedicated project that shares no files, documents or other means of passing text with other places. People can carry text across that boundary too.
- If a server crashes mid-step, its own recovery may repeat a side effect such as running a command. The same can happen in any Pi session.
- A proxy, relay or connection can delay or drop a request, including a stop. If a stop has not been confirmed and the work must end now, ask the receiver's operator to stop the session there.
- If someone takes a stored link key, they can read traffic for that link that they previously recorded and act as the caller until the receiver revokes the link. If they can also answer at the receiver's address, they can impersonate the receiver. Revoke the link on the receiving Pi and close it on the calling Pi.

## Finding peers on the local network

A sustained flood of valid-looking announcements can crowd out a real peer. If the peer does not appear in the search, enter its address directly.

## Restoring Pi's stores

The `incoming.mark` and `outgoing.mark` files in Pi's data directory record how far Linked Pis had committed. Leave them out of store backups and keep the current files in place when restoring Pi's stores. Linked Pis detects older records at startup and ends the links in the restored stores.

A power loss or operating-system crash can also leave a Pi Roam 1.12 store behind its mark if SQLite loses a recent commit. Linked Pis treats that as a restore and ends every link in the affected store. Review the restore notice in **Inbox** and any work still running on the receiver before forming the links again. This remains possible until Pi gives plugins a commit that is durable on return.

## Restoring a whole machine

Restoring a whole-machine snapshot can roll back the link records and their marks together. Work performed since the snapshot can run again, be refused or be dropped. A revoked link can come back and an agent can ask again for work it already requested.

1. Keep the restored Pi stopped. Run `pi-roam paths` to find its data directory, using the same `--pi` or `--dir` as for the restored Pi if you set one. Remove `incoming.mark` and `outgoing.mark` from that directory.
2. Start Pi. The missing marks tell Linked Pis that the records were restored. It withdraws unused offers, revokes incoming links and stops their unfinished work. It records outgoing links as closing and marks their unfinished tasks **Lost**. A task marked **Lost** may still be running on the other Pi.
3. If any links ended on the restored Pi, open **Inbox** and review the restore notice listing them.

After any restore, use **Peer links on this Pi** in the other Pi's **Settings** to check for links made after the backup, which the restored server cannot know about. End those on the Pi that still holds them. Review any work that might still be running on the receiver before making fresh offers. See [Using Linked Pis](using.md#if-one-side-went-back-to-older-records).
