#!/bin/sh
# Recreate a hardened local SearXNG container in Podman (macOS or Linux), tuned for Pi.
# Safe to re-run: replaces only the "searxng" container. Settings live outside
# the container in ${SEARXNG_CONFIG_DIR:-$HOME/.local/share/searxng/config}.
#
#   sh setup-podman.sh
#
# Pi uses it through ~/.config/rpiv-web-tools/config.json (http://127.0.0.1:8989).

set -eu

if [ -n "${PODMAN:-}" ]; then
	PODMAN_BIN="$PODMAN"
elif command -v podman >/dev/null 2>&1; then
	PODMAN_BIN="$(command -v podman)"
elif [ -x /opt/podman/bin/podman ]; then
	PODMAN_BIN=/opt/podman/bin/podman
else
	echo "podman not found in PATH or /opt/podman/bin/podman" >&2
	exit 1
fi

MACHINE="${PODMAN_MACHINE:-podman-machine-default}"
NAME="${SEARXNG_CONTAINER_NAME:-searxng}"
PORT="${SEARXNG_PORT:-8989}"
IMAGE="${SEARXNG_IMAGE:-docker.io/searxng/searxng:latest}"
CONFIG="${SEARXNG_CONFIG_DIR:-$HOME/.local/share/searxng/config}"
SETTINGS="$CONFIG/settings.yml"

if [ ! -f "$SETTINGS" ]; then
	echo "Missing $SETTINGS" >&2
	echo "Copy config/searxng/settings.yml there and replace secret_key with: openssl rand -hex 32" >&2
	exit 1
fi

if grep -q 'REPLACE_WITH_64_HEX_CHARS' "$SETTINGS"; then
	echo "Refusing to start: replace secret_key in $SETTINGS first (e.g. openssl rand -hex 32)." >&2
	exit 1
fi

OS="$(uname -s)"
if [ "$OS" = "Darwin" ]; then
	if ! "$PODMAN_BIN" machine list --format '{{.Name}} {{.Running}}' 2>/dev/null | grep -Eq "^${MACHINE}\*? true"; then
		"$PODMAN_BIN" machine start "$MACHINE"
	fi
fi

"$PODMAN_BIN" pull "$IMAGE"
"$PODMAN_BIN" rm -f "$NAME" 2>/dev/null || true
"$PODMAN_BIN" run -d --name "$NAME" \
	--restart=on-failure:5 \
	--read-only \
	--user 977:977 \
	--cap-drop=ALL \
	--security-opt=no-new-privileges \
	--memory=384m \
	--pids-limit=64 \
	--log-opt max-size=5m \
	--tmpfs /tmp:rw,noexec,nosuid,size=32m \
	--tmpfs /var/cache/searxng:rw,noexec,nosuid,size=64m,U \
	-p "127.0.0.1:$PORT:8080" \
	-e "SEARXNG_BASE_URL=http://127.0.0.1:$PORT/" \
	-e FORCE_OWNERSHIP=false \
	-e GRANIAN_WORKERS=1 \
	-e GRANIAN_BLOCKING_THREADS=4 \
	-v "$CONFIG:/etc/searxng:${SEARXNG_VOLUME_OPTS:-ro}" \
	"$IMAGE"

# On macOS Podman Machine, install a user systemd unit inside the VM so this
# container restarts automatically when the VM boots.
if [ "$OS" = "Darwin" ]; then
	printf '%s\n' \
		'[Unit]' \
		'Description=SearXNG container (local search for the Pi agent)' \
		'After=network-online.target' \
		'Wants=network-online.target' \
		'' \
		'[Service]' \
		'Type=oneshot' \
		'RemainAfterExit=yes' \
		"ExecStart=/usr/bin/podman start $NAME" \
		"ExecStop=/usr/bin/podman stop -t 10 $NAME" \
		'TimeoutStartSec=180' \
		'' \
		'[Install]' \
		'WantedBy=default.target' \
		| "$PODMAN_BIN" machine ssh 'mkdir -p ~/.config/systemd/user && cat > ~/.config/systemd/user/searxng.service && export XDG_RUNTIME_DIR=/run/user/$(id -u) && systemctl --user daemon-reload && systemctl --user enable searxng.service' >/dev/null
fi

i=0
until env -u SSL_CERT_FILE curl -sf -m 2 -o /dev/null "http://127.0.0.1:$PORT/healthz"; do
	i=$((i + 1))
	[ "$i" -gt 60 ] && { echo "SearXNG did not answer on port $PORT" >&2; exit 1; }
	sleep 1
done
echo "SearXNG is up on http://127.0.0.1:$PORT (JSON API: /search?q=...&format=json)"
