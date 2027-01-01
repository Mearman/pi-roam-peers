# Link Pis on a local network

Give the receiving Pi an HTTPS name the calling machine can resolve. A reverse proxy ends TLS and forwards requests to Pi Roam over a connection the receiver's operator controls.

1. Choose a DNS name such as `receiver.example.net`. Configure the proxy to serve that name over HTTPS, preserve the request path and forward the original Host header to Pi Roam. Pass WebSocket upgrades on `/chord` so you can also open Pi Roam through the proxy.
2. If your proxy reaches the receiving Pi from another machine or container, start Pi on an interface it can reach. If that Pi is already running, stop it before starting it with the new listen address. If the proxy shares the receiving Pi's loopback interface, keep Pi listening there.

Requires a machine running the receiving Pi with a firewall in place. Use the receiving server's own Pi Roam data directory and port. Allow only the proxy to reach Pi's plain HTTP port and allow only the intended callers to reach the proxy's HTTPS port.

```sh
pi-roam start --host 0.0.0.0
```

3. On the receiver, open **Public address** in the Pi's **Settings**, enter the proxy's name in **Host name** and select **Add**. The first host name is the name Pi advertises in offers.
4. Use a certificate for the proxy's DNS name whose issuer the calling Pi's Node.js trusts. For a private CA, use a PEM file containing the CA certificate and set `NODE_EXTRA_CA_CERTS` in the caller's service environment before starting Pi. Node reads it at process startup. [Node.js CLI documentation](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) ([archived copy](https://web.archive.org/web/20261223055730/https://nodejs.org/api/cli.html#node_extra_ca_certsfile)).

Requires a machine running the calling Pi and a trusted copy of your private CA certificate. Run this when starting the caller, with the path to your PEM file. Use the same setting on its service if it starts automatically.

```sh
NODE_EXTRA_CA_CERTS=/path/to/ca.pem pi-roam start
```

5. From the caller's machine, use the [one-request check](tailnet.md#check-the-receiver) with the proxy's HTTPS origin. If you use a private CA, make sure curl also trusts it through its own certificate store. Then [form a link](using.md#form-a-link).
