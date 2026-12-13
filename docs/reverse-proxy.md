# Reverse proxy integration

Run the monitor on its own HTTPS hostname at the root path. Put only the monitor and the intended proxy on an isolated Docker backend, or use a loopback upstream when the proxy is on the same host. Set the monitor's `listen.transport` to `proxy` and list the proxy's exact backend IP in `listen.trustedProxies`. Keep the public host and any non-default HTTPS port in `listen.allowedHosts`. The proxy must preserve the client-facing `Host` and set `X-Forwarded-Proto: https` from the TLS connection.

The monitor checks the immediate TCP peer before using forwarding information. It walks `X-Forwarded-For` from right to left, skips only explicitly trusted addresses, and uses the first remaining address for login throttling. The trusted edge must append its actual peer address or replace the incoming list with a verified address. A sole edge can overwrite the list. An edge behind another load balancer must accept earlier entries only from designated proxies. An absent list uses the immediate peer; invalid addresses, overlong lists and ambiguous forwarded schemes fail closed. `Forwarded`, `X-Forwarded-Host`, `X-Forwarded-Scheme`, `X-Real-IP` and other auxiliary headers have no authority over the monitor's Host, Origin or client address checks.

The proxy-facing `GET /healthz` uses the normal trust checks. The container's `scripts/healthcheck.js` uses a local liveness route in proxy mode, with no spoofed forwarding headers. This route accepts an allowed Host and a direct loopback connection only. Use a wildcard or loopback monitor listener to enable this local probe. The public readiness check is an authenticated overview request with a fresh source snapshot.

## Run the Compose example

1. Prepare the input directories and private state directory in [the installation guide](install.md#docker-compose). Copy `deployment/config.proxy.example.json` into the mounted monitor config directory as `config.json`. Set the input file paths. The example uses Docker backend addresses in `172.30.53.0/29`. If this overlaps an existing network, update the subnet, Caddy's IP, and `trustedProxies` together.
2. Provide `cert.pem` and `key.pem` for `localhost` in the directory named by `DHCP_MONITOR_PROXY_TLS_DIR`. Use a certificate issued by a CA you trust and grant the configured container identity read access. The monitor sees no TLS private key. The default published port is `127.0.0.1:8443`. For another port update `DHCP_MONITOR_PROXY_PORT` and the allowed Host; the Caddy listener remains 8443 inside its container.
3. Use a Docker Compose version that supports `!reset`. Render the merged configuration first. The monitor service should have no `ports` entry. [Compose merge rules](https://docs.docker.com/reference/compose-file/merge/)

   ~~~sh
   docker compose -f compose.yaml -f compose.proxy.yaml config
   docker compose -f compose.yaml -f compose.proxy.yaml build monitor
   docker compose -f compose.yaml -f compose.proxy.yaml run --rm --no-deps monitor doctor --config /etc/dhcp-monitor/config.json
   docker compose -f compose.yaml -f compose.proxy.yaml run --rm --no-deps monitor init-admin --config /etc/dhcp-monitor/config.json
   docker compose -f compose.yaml -f compose.proxy.yaml up -d --wait
   curl --cacert local-ca.pem https://localhost:8443/healthz
   ~~~

   For an existing installation, retain the account and skip `init-admin`. Verify sign-in from the browser, then open the lease overview and logout.

## Nginx Proxy Manager

1. Create a dedicated network for the monitor backend. The example uses a documentation-only hostname and sample Docker subnet. Retain the proxy's normal front-end network for incoming HTTPS and certificate management.

   ~~~sh
   docker network create --internal --subnet 172.30.53.0/29 dhcp-monitor-backend
   ~~~

2. Add the network to the Nginx Proxy Manager Compose service, called `app` in the standard setup. Keep its existing networks. Assign the stable backend IP that the monitor will trust.

   ~~~yaml
   services:
     app:
       networks:
         default:
         monitor_backend:
           ipv4_address: 172.30.53.2
   networks:
     monitor_backend:
       external: true
       name: dhcp-monitor-backend
   ~~~

3. Use the following override with the monitor's base Compose file. Keep its state and inputs as configured. In the monitor JSON set `transport` to `proxy`, `host` to `0.0.0.0`, `trustedProxies` to `["172.30.53.2"]` and `allowedHosts` to the browser-facing DNS name, for example `["monitor.example"]` for HTTPS port 443. Remove direct TLS `cert` and `key` fields when switching to proxy mode.

   ~~~yaml
   services:
     monitor:
       ports: !reset []
       networks:
         monitor_backend:
           aliases: [dhcp-monitor-upstream]
   networks:
     monitor_backend:
       external: true
       name: dhcp-monitor-backend
   ~~~

4. In Nginx Proxy Manager open **Hosts → Proxy Hosts → Add Proxy Host**. Set **Domain Names** to the browser-facing name, **Scheme** to `http`, **Forward Hostname / IP** to `dhcp-monitor-upstream`, and **Forward Port** to `3005`. Select an access policy appropriate for your network. In the **SSL** tab select a certificate covering that name and enable **Force SSL**. Use a real DNS name for a publicly issued certificate, or import a certificate from a private CA.
5. On Nginx Proxy Manager 2.17.1, add these lines in the host's **Advanced** tab when it terminates client TLS. They derive the scheme from the TLS connection and prevent client-supplied values from overriding it. Leave forced-SSL forwarded-protocol trust disabled at this edge. The bundled Host mapping preserves the port for matched authorities; verify it when using a non-default HTTPS port. [Nginx Proxy Manager upstream template](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/v2.17.1/docker/rootfs/etc/nginx/conf.d/include/proxy.conf)

   ~~~nginx
   set $x_forwarded_proto $scheme;
   set $x_forwarded_scheme $scheme;
   ~~~

   If an older Nginx Proxy Manager version has no such variables, inspect its generated configuration first. The upstream should set one `X-Forwarded-Proto` from the TLS connection. Keep its default direct-TLS scheme handling where it already does this.
6. Recreate both services with the reviewed network configuration. From the monitor project confirm it is healthy and has no published port. Open `https://monitor.example/healthz` using the deployed name and CA trust, then sign in and check the overview. HTTP 403 usually indicates an unexpected proxy peer, Host, scheme or Origin. HTTP 502 usually points to the shared network, upstream alias, or port. In the browser, use the same public address for the page and API calls.

## Nginx, Caddy and Traefik

### Nginx

Within the TLS virtual host, preserve the request authority and set the scheme from Nginx. This example overwrites the forwarded IP at a sole edge. [Nginx proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)

~~~nginx
location / {
    proxy_pass http://dhcp-monitor-upstream:3005;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}
~~~

### Caddy

Use `reverse_proxy dhcp-monitor-upstream:3005` in the HTTPS site block. Its default HTTP upstream preserves Host and handles the forwarded proto and client address. If another proxy is in front, configure Caddy's `trusted_proxies` and use strict right-to-left parsing. [Caddy reverse proxy headers](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#headers)

### Traefik

Use a TLS router on the secure entry point and an HTTP upstream at `http://dhcp-monitor-upstream:3005` with `passHostHeader: true`. The file provider can define this backend without giving the monitor or proxy access to the Docker socket. Leave `forwardedHeaders.insecure` off. Configure `forwardedHeaders.trustedIPs` only for deliberate upstream proxies. The normal Traefik forwarding headers need no middleware on the monitor route. [Traefik entry points](https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/) · [Traefik service options](https://doc.traefik.io/traefik/reference/routing-configuration/http/load-balancing/service/)
