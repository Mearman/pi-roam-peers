# Radius and peer links

Radius remote access can carry signed-in browser traffic and invitation traffic. Use a [tailnet](tailnet.md) or [local HTTPS address](local-network.md) for a peer link.

A link request uses the plugin's public HTTP route without a Radius sign-in. In Pi Roam 1.12, Radius's host link accepts anonymous invitation traffic only under the invitation path, so an unsigned-in link request cannot reach the plugin route through the relay. If an offer also shows a Radius address, check that it includes a reachable HTTPS host address for the receiver. [Pi Roam's Radius host link](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-link.ts)

[W33](work.md#w33-servers-radius-lists) adds Radius as a discovery source. A discovery result still needs a reachable address and an offer from the receiving administrator.
