# Local Web Search Stack for Pi (SearXNG + `rpiv-web-tools` + `web_fetch_rendered`)

Pair this extension with a local SearXNG container and [`@juicesharp/rpiv-web-tools`](https://www.npmjs.com/package/@juicesharp/rpiv-web-tools) to give Pi full local web search and page reading with zero third-party search API keys:

| Tool | Provided by | Role |
|---|---|---|
| `web_search` | `@juicesharp/rpiv-web-tools` + local SearXNG | Private metasearch over local JSON API |
| `web_fetch` | `@juicesharp/rpiv-web-tools` | Fast plain-HTTP fetch for static pages, docs, JSON |
| `web_fetch_rendered` | `pi-web-fetch-rendered` (this repo) | Headless local Chromium fallback for JavaScript-only apps |

---

## 1. Install the Pi packages

```bash
pi install git:github.com/seiichi-yoshimune/pi-web-fetch-rendered
pi install npm:@juicesharp/rpiv-web-tools
```

---

## 2. Configure SearXNG

Create the local config directory and copy the included `settings.yml`:

```bash
mkdir -p ~/.local/share/searxng/config
cp config/searxng/settings.yml ~/.local/share/searxng/config/settings.yml
```

Generate a fresh 64-character hex secret key and put it into `settings.yml`:

```bash
SECRET="$(openssl rand -hex 32)"
python3 -c '
import pathlib, sys
p = pathlib.Path.home() / ".local/share/searxng/config/settings.yml"
p.write_text(p.read_text().replace("REPLACE_WITH_64_HEX_CHARS", sys.argv[1]))
' "$SECRET"
```

What the included `config/searxng/settings.yml` does:
- Enables `json` output (required by `rpiv-web-tools`).
- Keeps only fast, non-CAPTCHA engines (`duckduckgo`, `yahoo`) for low memory and reliable responses.
- Disables Valkey/Redis and rate-limiting since the instance binds to `127.0.0.1` only.

---

## 3. Start the hardened SearXNG container

### Option A: Podman (macOS or Linux)

The included script runs SearXNG as a rootless, read-only, capability-dropped container bound strictly to `127.0.0.1:8989`:

```bash
sh config/searxng/setup-podman.sh
```

Notes:
- On **macOS**, the script starts `podman-machine-default` if needed and installs a user systemd unit inside the VM so the `searxng` container starts automatically with the VM.
- On **SELinux-enforcing Linux** (e.g. Fedora/RHEL), run with `SEARXNG_VOLUME_OPTS=ro,Z sh config/searxng/setup-podman.sh`.
- Override defaults via environment variables: `SEARXNG_PORT`, `SEARXNG_CONFIG_DIR`, `SEARXNG_CONTAINER_NAME`, `PODMAN`, `PODMAN_MACHINE`.

### Option B: Docker (macOS, Linux, or Windows)

```bash
docker run -d --name searxng \
  --restart=on-failure:5 \
  --read-only \
  --user 977:977 \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --memory=384m \
  --pids-limit=64 \
  --tmpfs /tmp:rw,noexec,nosuid,size=32m \
  --tmpfs /var/cache/searxng:rw,noexec,nosuid,size=64m \
  -p 127.0.0.1:8989:8080 \
  -e SEARXNG_BASE_URL=http://127.0.0.1:8989/ \
  -e FORCE_OWNERSHIP=false \
  -e GRANIAN_WORKERS=1 \
  -e GRANIAN_BLOCKING_THREADS=4 \
  -v "$HOME/.local/share/searxng/config:/etc/searxng:ro" \
  docker.io/searxng/searxng:latest
```

*(Note: Docker's `--tmpfs` does not accept Podman's `,U` flag; if `/var/cache/searxng` needs ownership for UID `977`, add `uid=977,gid=977` to that `--tmpfs` option.)*

---

## 4. Point `rpiv-web-tools` at local SearXNG

Copy the included config:

```bash
mkdir -p ~/.config/rpiv-web-tools
cp config/rpiv-web-tools/config.json ~/.config/rpiv-web-tools/config.json
```

Or configure it interactively inside Pi with `/web-tools`.

---

## 5. Verify

Check SearXNG directly:

```bash
curl -sf "http://127.0.0.1:8989/healthz" && echo "OK"
curl -sf "http://127.0.0.1:8989/search?q=pi+coding+agent&format=json" | head -c 300
```

Then start Pi and run `/reload` (if already open). You should now have `web_search`, `web_fetch`, and `web_fetch_rendered` available.

---

## Security Notes

- **Loopback only:** SearXNG binds to `127.0.0.1:8989`, never exposed to the LAN.
- **Hardened container:** Read-only root filesystem, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, non-root UID `977`, bounded memory (`384m`) and PIDs (`64`).
- **SSRF protection in `web_fetch_rendered`:** Blocks private/loopback/link-local/reserved IPv4 & IPv6 addresses (including IPv4-mapped and NAT64 IPv6), local hostnames (`.localhost`, `.local`, `.internal`, `.lan`, etc.), embedded URL credentials, and checks every redirect hop manually before spawning the browser.
- **Isolated browser profile:** Every `web_fetch_rendered` call uses a fresh temporary `--user-data-dir` deleted immediately after exit — no cookies, history, extensions, or logged-in sessions are ever shared with your personal browser.
