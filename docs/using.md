# Using Linked Pis

Administrators can form, change and end links from their projects. Each link lets one project on a calling Pi hand work to one project on a receiving Pi.

## Install from a local folder

Pi Roam installs runtime dependencies for git and npm sources. For a folder source it uses the dependencies already installed beside the plugin. Use the [git install](../README.md#install) or a fresh checkout on the server.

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

- On the receiving Pi, change **Follow-ups**, **Tasks at once** or **Onward delegation**, then select **Save limits**. To change **Expiry**, enter the new duration and select **Set expiry**. Expiry stops new work and follow-ups. Use **Tasks** to follow or stop existing work.
- On the calling Pi, change **Receiver addresses, one per line** and select **Save addresses**. Keep the HTTPS origin for each route that reaches the same receiving Pi. **Agents here may use this link** controls permission for agents in the calling project.

## Hand over, follow up or stop a task

1. Open **Tasks** on the calling link. Enter the work under **Task text** and select **Hand over**.
2. Read the task's state and **Last answer** in its row. If the link allows follow-ups, enter **Follow-up text** on the task and select **Send follow-up**.
3. Select **Stop** to end the task. If the calling Pi shows **Stop asked, not confirmed**, the receiver may still be working. A receiving administrator can open **Tasks** on the incoming link and select **Stop** there. Select **Open session** on the receiving task to see its Pi session.

## Agent tools

Turn on **Agents here may use this link** in the calling link's **Settings** to allow eligible agents to use it. The **Linked Pis** tool switches control which tools are available to the main conversation.

| Tool | What it does |
| --- | --- |
| `mearman__peers__tools__links` | Lists links available to the session and their state. |
| `mearman__peers__tools__start` | Hands work over a link and returns a task ID. The answer arrives as a message. |
| `mearman__peers__tools__send` | Sends a follow-up to a task this session started. |
| `mearman__peers__tools__stop` | Asks to stop a task this session started. Confirmation arrives later. |
| `mearman__peers__tools__tasks` | Lists the session's recent tasks and their state. |

## End a link

- On the receiving Pi, select **Revoke link** and confirm with **Revoke**. The receiver stops unfinished tasks on that link. The link's **Settings** show **Ended**, its reason and whether the receiver has sent that information back. Keep the ended row if the caller still needs to hear why. **Remove from the list** and **Remove ended link** remove that record from the receiving Pi.
- On the calling Pi, select **Close link** and confirm with **Close**. The receiver stops unfinished tasks when it gets the request. If the link shows **Closing, not confirmed: tasks may still run on the other server**, leave the caller retrying or ask the receiving administrator to revoke it there. **Give up** stops the caller retrying. Check on the receiver if work might still be running.

A place administrator can see the end state and its reason in that link's **Settings**. An owner can also open **Peer links on this Pi** in the server's **Settings** to see both directions across projects and open individual links.

## If one side went back to older records

When a Pi detects that one side went back to older records, the affected link ends with the reason **One of the two servers went back to older records**. The **Inbox** request titled **Linked Pis records** asks administrators to acknowledge the notice. Owners see the affected link and any other local links that may need review. On each Pi, open the server's **Settings**, select **Peer links on this Pi** and review the full list. Check when the records were restored and which other links or tasks could be affected. Close or revoke any other affected links in their own **Settings**, then make fresh offers for the links you still need. See [Restoring a whole machine](limits.md#restoring-a-whole-machine) before starting a restored Pi.
