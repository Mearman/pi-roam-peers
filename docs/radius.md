# Radius and peer links

Find Pis can show names from the caller's Radius account. These are unverified directory entries. The Radius operator can read traffic carried by Radius and impersonate hosts. Ask the receiver's administrator for an offer code and a reachable direct address, such as a [tailnet](tailnet.md) or [local HTTPS address](local-network.md).

Pi Roam 1.12.0 requires a Radius principal for the Pi page channel outside the invitation path. A public port forward allows visitors to other ports, but a forward to Pi's own port answers HTTP 404 before it reaches the plugin. See [Pi Roam's Radius host link](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-link.ts#L371-L381) and [forward routing](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/radius/remote-forward.ts#L69-L80).
