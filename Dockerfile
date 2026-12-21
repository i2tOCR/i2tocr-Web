FROM caddy:2-alpine@sha256:e70b164da81ef698b3ad19af799ea6086ce6d9e48ed4079eb9fe26f6fbf14ee5

ENV XDG_CONFIG_HOME=/tmp/caddy-config \
    XDG_DATA_HOME=/tmp/caddy-data

# The site listens on an unprivileged port with no Linux capabilities.
RUN setcap -r /usr/bin/caddy

COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY index.html privacy-policy.html support.html download.html /srv/
COPY images/ /srv/images/
COPY css/ /srv/css/
COPY js/ /srv/js/

RUN grep -Fq 'name="ocr-endpoint" content="api/ocr/sync"' /srv/index.html

USER 10001:10001
EXPOSE 8080

ENTRYPOINT []
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
