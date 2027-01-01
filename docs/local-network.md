# Link Pis on a local network

Give the receiving Pi an HTTPS name the calling machine can resolve. A reverse proxy ends TLS and forwards requests to Pi Roam over a connection the receiver's operator controls.

## Put Caddy in front of the receiver

On the receiving machine, leave Pi Roam listening on loopback and note its port. In this example Pi Roam listens on `127.0.0.1:3141` and the proxy serves `https://receiver.example.net:8443`. Replace the name with one that resolves to the receiving machine from the caller, and replace `3141` with the receiver's port. Allow only the intended callers to reach the proxy's HTTPS port.

Requires a machine running the receiving Pi with Caddy installed. Save this as `Caddyfile` on that machine.

```caddyfile
{
    auto_https disable_redirects
    skip_install_trust
}

receiver.example.net:8443 {
    tls internal
    reverse_proxy 127.0.0.1:3141
}
```

Requires a machine with that Caddyfile. Start Caddy from the directory where you saved it.

```sh
caddy run --config Caddyfile
```

Caddy issues the site certificate with its internal CA. The proxy preserves the request path and original Host header, and handles WebSocket upgrades on `/chord` for browsers. If your proxy runs on a different machine or in a container, make Pi Roam listen on an address the proxy can reach using `pi-roam start --host <listen-address>` after stopping the receiver. Allow only the proxy to reach the receiver's plain HTTP port.

On the receiver, open **Public address** in the Pi's **Settings**. Enter `receiver.example.net:8443` in **Host name** and select **Add**. Enter the host without `https://` and include `:port` in **Host name** when it is not 443. Pi advertises the first host name in its offers.

## Trust the receiver's certificate

Copy the internal CA's public root certificate, `pki/authorities/local/root.crt` under Caddy's data directory, to the caller over a trusted route. Save it there as a PEM file, for example `/path/to/ca.pem`. A certificate from a CA the calling Pi already trusts needs no extra trust configuration. [Caddy's data directory](https://caddyserver.com/docs/conventions#data-directory) ([archived copy](https://web.archive.org/web/20261218110533/https://caddyserver.com/docs/conventions)).

Requires a machine running the calling Pi with a trusted copy of the private CA certificate. Stop the caller before starting it again with `NODE_EXTRA_CA_CERTS`. Keep any `--port`, `--host` or `--dir` arguments you used before. If a service starts Pi, set the variable in the service environment and restart it. Node reads it at process startup. [Node.js CLI documentation](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) ([archived copy](https://web.archive.org/web/20261223055730/https://nodejs.org/api/cli.html#node_extra_ca_certsfile)).

```sh
pi-roam stop
NODE_EXTRA_CA_CERTS=/path/to/ca.pem pi-roam start
```

Requires a machine that can reach the proxy and has a copy of the CA certificate. From the caller's machine, check that the HTTPS request reaches the receiver's plugin. A JSON reply such as `{"versions":[1]}` means it did.

```sh
curl --cacert /path/to/ca.pem --fail --silent --show-error --header 'Content-Type: application/json' --data '{"v":999}' 'https://receiver.example.net:8443/x/mearman.peers/v1'
```

Then [form a link](using.md#form-a-link).
