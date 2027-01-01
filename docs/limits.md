# Link limits and recovery

Link limits control which work a receiving Pi accepts. Choose the receiving project and the people who run it as carefully as you choose which work to send.

- The receiver's operator can see everything a task does. Send only work you trust that operator to handle.
- A task uses the tools and access of its receiving project. Incoming text can try to direct the receiving agent, and an answer can try to direct the calling agent. Treat both as text from another server. For a hard boundary, use a dedicated project that shares no files, documents or other means of passing text with other places. People can carry text across that boundary too.
- If a server crashes mid-step, its own recovery may repeat a side effect such as running a command. The same can happen in any Pi session.
- A proxy, relay or connection can delay or drop a request, including a stop. If a stop has not been confirmed and the work must end now, ask the receiver's operator to stop the session there.
- If someone takes a stored link key, they can read traffic for that link that they previously recorded and act as the caller until the receiver revokes the link. If they can also answer at the receiver's address, they can impersonate the receiver. Revoke the link on the receiving Pi and close it on the calling Pi.

## Restoring a whole machine

Restoring a snapshot of a whole machine can restore both the link records and the separate marks that say how far those records had progressed. Work performed since the snapshot can run again, be refused or be dropped. A revoked link can come back and an agent can ask again for work it already requested. Ending links on the machine before restoring it leaves those ends outside the snapshot.

[W27](work.md#w27-a-server-restored-from-a-backup) adds the restore marks and automatic recovery. With W27 installed, keep Pi stopped after restoring the machine and remove the peer-link mark files for both stores before starting it. Pi then knows the records were restored. It withdraws unused offers, revokes incoming links and stops their unfinished work. It records outgoing links as closing and marks their unfinished tasks **Lost**. A task marked **Lost** may still be running on the other Pi.

Until W27 ships, end the affected links on the other Pi before bringing a restored server back online. If the restored Pi was the receiver, use **Close link** and **Give up** if the close cannot be confirmed. If it was the caller, use **Revoke link** on the receiving Pi.

After any restore, use **Peer links on this Pi** in the other Pi's **Settings** to check for links made after the backup, which the restored server cannot know about. End those on the Pi that still holds them. Review any work that might still be running on the receiver before making fresh offers. See [Using Linked Pis](using.md#if-one-side-went-back-to-older-records).
