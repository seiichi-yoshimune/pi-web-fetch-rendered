# pi-web-fetch-rendered

A zero-dependency [Pi](https://pi.dev) extension that adds a `web_fetch_rendered` tool for reading JavaScript-rendered web pages using a locally installed headless Chromium browser — plus a complete guide and hardened configuration for pairing it with local SearXNG (`web_search` / `web_fetch`).

## Features

- **Local headless rendering:** Uses an existing Chrome, Chromium, Brave, Edge, or Vivaldi installation (`--headless=new --dump-dom`) — no Playwright, Puppeteer, or external API required.
- **Cross-platform browser discovery:** Auto-detects Chromium-based browsers on **macOS**, **Linux**, and **Windows**, or honors `PI_RENDER_BROWSER`.
- **Clean Markdown-like output:** Prefers `<main>` / `<article>`, strips navigation/script/style noise, decodes HTML entities, preserves headings, code blocks, lists, and absolute links.
- **Throwaway browser profile:** Runs each request in a fresh temporary profile with no stored cookies, extensions, or logins, and cleans it up immediately.
- **SSRF & redirect protection:** Rejects private, loopback, link-local, multicast, and reserved IPv4/IPv6 ranges (including IPv4-mapped and NAT64 IPv6), local domain suffixes, and non-`http(s)` URLs — validating DNS resolution on every redirect hop before launching the browser.
- **Zero runtime dependencies:** Built exclusively on Node.js built-in modules.

## Install

Install directly into Pi from GitHub:

```bash
pi install git:github.com/seiichi-yoshimune/pi-web-fetch-rendered
```

Or try it for a single session without modifying your Pi settings:

```bash
pi -e git:github.com/seiichi-yoshimune/pi-web-fetch-rendered
```

### Requirements

- Node.js / Pi
- Any locally installed Chromium-based browser (Google Chrome, Chromium, Brave, Microsoft Edge, or Vivaldi)

## Tool: `web_fetch_rendered`

Once installed, Pi exposes the `web_fetch_rendered` tool to the model:

| Parameter | Type | Default | Range | Description |
|---|---|---|---|---|
| `url` | `string` (required) | — | `http://` or `https://` | Public URL to render |
| `max_chars` | `number` (optional) | `6000` | `500`–`20000` | Maximum characters of extracted text to return |
| `wait_ms` | `number` (optional) | `8000` | `1000`–`20000` | Virtual time budget in ms for client-side JS to run |

### Browser Configuration

By default, the extension searches standard install paths and `PATH` on macOS, Linux, and Windows. To force a specific browser executable, set `PI_RENDER_BROWSER`:

```bash
# macOS
export PI_RENDER_BROWSER="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"

# Linux
export PI_RENDER_BROWSER="/usr/bin/chromium"
# or a binary name on PATH:
export PI_RENDER_BROWSER="chromium"

# Windows (PowerShell)
$env:PI_RENDER_BROWSER = "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

## Full Local Web Search Setup (SearXNG + `rpiv-web-tools`)

`web_fetch_rendered` is designed as a companion to `web_search` and `web_fetch` (from `@juicesharp/rpiv-web-tools` backed by a local SearXNG instance), giving Pi a completely local, API-key-free web stack:

- See **[`docs/searxng-setup.md`](docs/searxng-setup.md)** for the full setup guide.
- Ready-to-use templates live in:
  - [`config/searxng/settings.yml`](config/searxng/settings.yml) — tuned SearXNG config (JSON API enabled, fast non-CAPTCHA engines, no Valkey needed)
  - [`config/searxng/setup-podman.sh`](config/searxng/setup-podman.sh) — hardened rootless Podman container script (macOS & Linux)
  - [`config/rpiv-web-tools/config.json`](config/rpiv-web-tools/config.json) — `rpiv-web-tools` config pointing at `http://127.0.0.1:8989`

## Development & Tests

```bash
npm test
```

## License

[MIT](LICENSE) — Seiichi Yoshimune
