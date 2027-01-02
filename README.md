# Linked Pis

Linked Pis connects two Pi Roam servers in one direction. The calling Pi can hand work to a place on the receiving Pi, follow its progress and stop it within the permissions set by that place's administrator.

## Install

Linked Pis requires Node.js 26.15.1 or later and Pi Roam 1.12 or later in the 1.x series.

Requires a machine for each Pi. Install and start Pi Roam on each machine. If the installer puts `pi-roam` outside your shell's path, follow its instructions to add it before running `pi-roam start`. [Pi Roam installation instructions](https://pi.dev/download#download-roam) ([archived copy](https://web.archive.org/web/20261222092139/https://pi.dev/download)).

```sh
curl -fsSL https://pi.dev/roam/install.sh | sh
pi-roam start
```

On each Pi, open the link printed by `pi-roam start` in your browser to sign in as the owner. If you need a fresh link, run `pi-roam login --link`. Add a provider under **Pick a model provider**, then open **Coding**. In the sidebar, select **More to make** and **New project…**. Choose the project's folder. On the receiver, select a **Model** so the project can answer tasks. Select **Make**.

Requires a machine with Pi Roam running. Install the plugin on both the Pi that will send tasks (the caller) and the Pi that will answer them (the receiver).

```sh
pi-roam plugin install git:github.com/Mearman/pi-roam-peers@v0.1.0
```

Review the plugin and enter `y` at the `Install? [y/N]` prompt. Pass `--yes` to accept without the prompt.

## Form a link

Give the receiving Pi an HTTPS address the caller can reach. Use a [tailnet](docs/tailnet.md) or a [local network with TLS](docs/local-network.md), then [form a link from the two projects](docs/using.md#form-a-link). Wait for **In use** on the calling link.

## Get a first answer

On the calling Pi, select the link in the project sidebar. In **Task text**, enter a short request such as “Name a primary colour” and select **Hand over**. The task row shows its progress. When the receiver answers, read **Last answer** in that row.

Work in both directions takes two links. [Agent tools](docs/using.md#agent-tools) are `links`, `start`, `send`, `stop` and `tasks`, each with the prefix `mearman__peers__tools__`.

See [Using Linked Pis](docs/using.md) to change or end a link, [Radius](docs/radius.md) for its relay limits, and [Link limits and recovery](docs/limits.md) before restoring a Pi.

## Licence

[MIT](LICENSE).
