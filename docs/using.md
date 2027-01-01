# Using Linked Pis

Administrators can form, change and end links from their projects. Each link lets one project on a calling Pi hand work to one project on a receiving Pi.

## Install from a local folder

Pi Roam installs runtime dependencies for git and npm sources. For a folder source it uses the dependencies already installed beside the plugin. The npm package is not published yet. Use the [git install](../README.md#install) or a fresh checkout on the server.

Requires a machine running Pi Roam and a checkout of this repository on that machine. Run these commands from the checkout before installing it into Pi. Use a checkout without development dependencies, which include a copy of Pi Roam with its own plugins.

```sh
npm install --omit=dev --ignore-scripts
pi-roam plugin install ./
```

## Choose the receiving project

A task runs with the tools, files, credentials and instructions the project gives the person making the offer. Use a dedicated place that shares nothing with other places if you need a hard boundary. Text can still travel between sessions through files or documents both can open, or through a person who copies it.

## Form a link

1. Set up the receiver's address first. Use the [tailnet guide](tailnet.md) or the [local network guide](local-network.md) and check it from the caller's machine.
2. On the receiving project, open **More to make**, choose **New thing…**, then choose **Link from a peer**. Name the link and set **Follow-ups**, **Tasks at once**, **Onward delegation** and **Link life in days**. The defaults allow follow-ups and three tasks at once, leave onward delegation off, and allow 30 days from forming.
3. Open the new link's **Settings** and select **Make offer**. Select **Copy code** and give the code to the calling project's administrator through a route you already trust. The code can be used once, expires after ten minutes and can only be seen when made. To cancel an unused offer, select **Withdraw offer**.
4. On the calling project, open **More to make**, choose **New thing…**, then choose **Linked Pi**. Name it and open its **Settings**. Enter the code in **Paste offer code** and select **Read offer code**. Review **Receiver addresses**, the receiver's claimed name, the limits and the lifetime before selecting **Form link**.
5. Check for **In use** on the calling Pi. If it says **Forming the link, not finished**, it is still waiting for a reply. If it says **The link could not be formed**, check that the receiver is reachable and get a fresh code. If you want to abandon a link that is still forming, select **Give up**.

## Change a link

- On the receiving Pi, change **Follow-ups**, **Tasks at once** or **Onward delegation**, then select **Save limits**. To change **Expiry**, enter the new duration and select **Set expiry**. Expiry stops new work and follow-ups. Existing tasks can still be followed or stopped once the task controls ship.
- On the calling Pi, change **Receiver addresses, one per line** and select **Save addresses**. Keep the HTTPS origin for each route that reaches the same receiving Pi. **Agents here may use this link** controls permission for agents in the calling project. The agent tools arrive with [W19](work.md#w19-the-agents-tools).

## End a link

- On the receiving Pi, select **Revoke link** and confirm with **Revoke**. The receiver stops unfinished tasks on that link. The link's **Settings** show **Ended**, its reason and whether the receiver has sent that information back. Keep the ended row if the caller still needs to hear why. **Remove from the list** and **Remove ended link** remove that record from the receiving Pi.
- On the calling Pi, select **Close link** and confirm with **Close**. The receiver stops unfinished tasks when it gets the request. If the link shows **Closing, not confirmed: tasks may still run on the other server**, leave the caller retrying or ask the receiving administrator to revoke it there. **Give up** stops the caller retrying. Check on the receiver if work might still be running.

A place administrator can see the end state and its reason in that link's **Settings**. An owner can also open **Peer links on this Pi** in the server's **Settings** to see both directions across projects and open individual links. The task list, handover and per-task stop actions arrive with [W25](work.md#w25-the-list-of-a-links-tasks).

## If one side went back to older records

When [W27](work.md#w27-a-server-restored-from-a-backup) detects that one side went back to older records, the affected link ends with the reason **One of the two servers went back to older records**. On each Pi, the owner opens the server's **Settings**, selects **Peer links on this Pi** and reviews the full list. Check when the records were restored and which other links or tasks could be affected. Close or revoke any other affected links in their own **Settings**, then make fresh offers for the links you still need. See [Restoring a whole machine](limits.md#restoring-a-whole-machine) before starting a restored Pi.
