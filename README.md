# Linked Pis

Linked Pis connects two Pi Roam servers in one direction. The calling Pi can hand work to a place on the receiving Pi, follow its progress and stop it within the permissions set by that place's administrator.

Both sides run a full Pi Roam server with this plugin installed, because the receiving server checks the link's permissions, keeps its records and runs the delegated session. To run your own agents' tools on more of your machines, you do not need this plugin: one Pi Roam server reaches them through [pi-env](https://www.npmjs.com/package/@earendil-works/pi-env), over SSH or as Radius environment machines, and those machines need no Pi Roam server. Use Linked Pis when the other machine runs its own Pi Roam server, with its own owner, sessions, storage or permissions.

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

## Release

The owner sets up GitHub and npm before enabling npm releases.

1. In GitHub **Settings → Environments**, create `npm`. Under **Deployment branches and tags**, choose **Selected branches and tags** and add a **Tag** rule for `v*`. Add `Mearman` as a required reviewer, leave **Prevent self-review** off so the owner can approve their own release, and clear **Allow administrators to bypass configured protection rules**. [GitHub deployment protection rules](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) ([archived copy](https://web.archive.org/web/20261220133456/https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)).
2. Restrict creation, updates and deletion of `v*` tags to repository administrators by creating this active tag ruleset. [GitHub rulesets API](https://docs.github.com/en/rest/repos/rules#create-a-repository-ruleset) ([archived copy](https://web.archive.org/web/20261126024006/https://docs.github.com/en/rest/repos/rules)).

   ```sh
   gh api --method POST repos/Mearman/pi-roam-peers/rulesets --input - <<'JSON'
   {
     "name": "Release tags",
     "target": "tag",
     "enforcement": "active",
     "bypass_actors": [
       {"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}
     ],
     "conditions": {"ref_name": {"include": ["refs/tags/v*"], "exclude": []}},
     "rules": [{"type": "creation"}, {"type": "update"}, {"type": "deletion"}]
   }
   JSON
   ```

3. If `pi-roam-peers` does not exist on npm yet, create it with a one-time interactive publish from a clean checkout of the intended release commit on `main`. With Node 26.15.1, run `node .github/scripts/runtime-shrinkwrap.ts` and then `npm publish --access public --ignore-scripts --registry=https://registry.npmjs.org` and complete npm's 2FA prompt. [npm first-publish guide](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/) ([archived copy](https://web.archive.org/web/20261205082343/https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/)).
4. In npm's settings for `pi-roam-peers`, add a **GitHub Actions** trusted publisher. Set **Organisation or user** to `Mearman`, **Repository** to `pi-roam-peers`, **Workflow filename** to `release.yml` and **Environment name** to `npm`. Enable **Allow npm publish** and leave **Allow npm dist-tag** off. Under **Publishing access**, choose **Require two-factor authentication and disallow tokens**. Complete the first automated publish within two days of adding the trusted publisher. [npm trusted publishing settings](https://docs.npmjs.com/trusted-publishers/) ([archived copy](https://web.archive.org/web/20261217133330/https://docs.npmjs.com/trusted-publishers/)).
5. In GitHub **Settings → Secrets and variables → Actions → Variables**, set the repository variable `NPM_TRUSTED_PUBLISHING` to `true`.

For a release, put matching versions in `package.json` and `plugin.json` and add the corresponding `CHANGELOG.md` entry. Once that commit is on `main` and contains the release workflow described here, push its matching `v<version>` tag. The workflow checks the commit and runs CI before creating the GitHub release. Approve the `npm` deployment to publish the package with a runtime shrinkwrap.

## Licence

[MIT](LICENSE).
