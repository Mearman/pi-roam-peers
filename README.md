# pi-roam-peers

A plugin for [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam) that links one Pi server to another, so an agent on one can hand work to the other, follow it and stop it.

It is being built. Nothing can be installed yet.

- [docs/design.md](docs/design.md): what a link must do and guarantee, whatever it is built with.
- [docs/plan.md](docs/plan.md): how it is built for Pi Roam, and in what order.
- [docs/decisions.md](docs/decisions.md): the choices made and why.

Work is tracked in this repository's issues.

## Developing

Node 26.15.1 or newer.

```sh
npm ci --ignore-scripts
npm run format        # Biome writes the formatting
npm run check         # TypeScript, Biome and pi-roam plugin check
npm test              # server tests and lint rule tests
npm run test:page     # page tests, on Pi Roam's page stand-ins
```

## Licence

MIT, see [LICENSE](LICENSE).
