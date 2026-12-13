# I2TOCR Web

Tesseract.js processes images in the browser. Cloud OCR sends a copy to the same site's OCR endpoint after the user selects a language and starts recognition.

## Run locally

Place the separate `i2tocr-OCR` checkout beside this repository, or set `I2TOCR_OCR_CONTEXT` in a local `.env` file. See [.env.example](.env.example) for the available settings.

```sh
docker compose up -d --build --wait
```

Open [the local site](http://127.0.0.1:4174/). The default override publishes Caddy on loopback. Caddy forwards OCR requests to the backend over the internal Docker network.

Run `npm ci`, `npm test`, `npx playwright install chromium` and `npm run test:browser` to check the JavaScript and browser flows.

## Optional Compose settings

- For an existing authenticated OCR integration, enable the `COMPOSE_FILE` line in a private `.env` and supply `I2T_OCR_COMPAT_KEY` through the deployment environment or that file. Restrict its permissions to the deployment account. The compatibility override requires a nonempty key, adds a loopback listener on port 18016 and lets Caddy supply the key to the backend. Keep the key out of client code.
- For an existing Docker reverse proxy, set `I2TOCR_EDGE_NETWORK` and use `docker compose -f compose.yaml -f deploy/compose.edge.example.yaml up -d --build --wait`. The external network must already exist.

## Nginx over HTTPS

The templates serve the app at `/i2t/`. The OCR route buffers uploads before passing them to the backend so slow clients do not consume its upload deadline. The 11 MiB request limit allows multipart overhead around a 10 MiB image.

Export `I2T_PUBLIC_IP` with the server's IPv4 address and set `I2T_TLS_CERT` and `I2T_TLS_KEY` to absolute paths for an existing certificate chain and private key. Use trusted paths without whitespace or shell metacharacters. Render only these variables so the Nginx request variables remain intact.

```sh
set -eu
: "${I2T_PUBLIC_IP:?}" "${I2T_TLS_CERT:?}" "${I2T_TLS_KEY:?}"
cd deploy/nginx
vars='$I2T_PUBLIC_IP $I2T_TLS_CERT $I2T_TLS_KEY'
envsubst "$vars" < ip-https.conf.template > ip-https.conf
envsubst "$vars" < ip-http-routes.conf.template > ip-http-routes.conf
envsubst "$vars" < reload-ip-certificate.template > reload-ip-certificate
```

Use the rendered HTTPS server block in the Nginx HTTP context. For a shared host, merge the three I2TOCR locations into the existing HTTPS server and preserve its other routes. Include the HTTP redirect snippet inside the corresponding port 80 server. Run `nginx -t` before reloading.

The optional systemd timer checks for certificate changes every 30 minutes. A separate certificate manager handles renewal. Install the rendered script at `/usr/local/libexec/i2t-reload-ip-certificate` with mode 0755 and both unit files in `/etc/systemd/system/`. Run `systemctl daemon-reload` and `systemctl enable --now i2t-ip-certificate.timer`.
