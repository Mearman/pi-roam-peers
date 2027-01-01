# Linked Pis

Linked Pis connects two Pi Roam servers in one direction. The calling Pi can hand work to a place on the receiving Pi, follow its progress and stop it within the permissions set by that place's administrator.

## Install

Requires a machine running Pi Roam 1.12 or later in the 1.x series. Run this on each Pi you want to link.

```sh
pi-roam plugin install git:github.com/Mearman/pi-roam-peers
```

## Form a link

1. Give the receiving Pi an HTTPS address the caller can reach. Use a [tailnet](docs/tailnet.md) where possible, or a [local network with TLS](docs/local-network.md).
2. On the receiving Pi, add a **Link from a peer** in the project where tasks should run. Name it, choose the limits, then open its **Settings** and select **Make offer**. Select **Copy code** and share the code privately with the calling project's administrator. The code is shown once and lasts ten minutes.
3. On the calling Pi, add a **Linked Pi** in the project that will use it. Open its **Settings**, enter the code in **Paste offer code**, and select **Read offer code**. Check the receiver's name, addresses, limits and lifetime, then select **Form link**. Wait for **In use**.
4. To hand work in the other direction, make a second link starting from the other Pi.

[W19](docs/work.md#w19-the-agents-tools) adds the agent tools `links`, `start`, `send`, `stop` and `tasks`. [W25](docs/work.md#w25-the-list-of-a-links-tasks) adds the task list and its actions. [W30](docs/work.md#w30-sources-the-search-and-the-greeting) adds discovery.

See [Using Linked Pis](docs/using.md) to change or end a link, [Radius](docs/radius.md) for its relay limits, and [Link limits and recovery](docs/limits.md) before restoring a Pi.

## Licence

[MIT](LICENSE).
