# Link Pis on a tailnet

Tailscale Serve is the preferred route between machines. It gives the receiving Pi an HTTPS address on your tailnet while Pi Roam listens on loopback.

1. On the receiver, leave Pi Roam listening on loopback and note its port.
2. Put Tailscale Serve in front of that port. Use the HTTPS name Serve prints, for example `https://receiver.example-tailnet.ts.net`.

Requires a machine running the receiving Pi and signed in to your tailnet, with permission to use Serve. Replace `3141` with the receiver's Pi Roam port. [Tailscale Serve command](https://tailscale.com/docs/reference/tailscale-cli/serve) ([archived copy](https://web.archive.org/web/20261221014859/https://tailscale.com/docs/reference/tailscale-cli/serve)).

```sh
tailscale serve --bg http://127.0.0.1:3141
```

3. On the receiver, open **Public address** in the Pi's **Settings**. Enter the Serve name in **Host name**, without `https://`, then select **Add**. Make sure the intended name is the first host name, which is the one Pi advertises in its offers.

## Check the receiver

From the caller's machine, set `PI_URL` to that HTTPS origin without a trailing slash and make this one request. A JSON reply such as `{"versions":[1]}` means the request reached Linked Pis. The request asks about a protocol version the server does not speak and needs no sign-in or offer code.

```sh test
curl --fail --silent --show-error --header 'Content-Type: application/json' --data '{"v":999}' "${PI_URL:?Set PI_URL to the receiving Pi origin}/x/mearman.peers/v1"
```

If the receiver uses a private CA, add `--cacert /path/to/ca.pem` to the curl command unless curl already trusts that CA. [Configure the calling Pi's trust](local-network.md#trust-the-receivers-certificate) separately.

Make the offer after this check. If the calling administrator sees an old address when they read the code, withdraw the unused offer on the receiver and make a new one. See [Using Linked Pis](using.md#form-a-link).
