/**
 * Fetching helper for the `web_fetch_rendered` Pi tool.
 *
 * Renders a page with a locally installed Chromium-based browser (headless, throwaway
 * profile) so JavaScript-only sites become readable. Uses only Node built-ins.
 */

import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { homedir, tmpdir } from "node:os";
import { isIP } from "node:net";
import { join, posix, win32 } from "node:path";

const USER_AGENT = "Mozilla/5.0 (compatible; pi-web-fetch-rendered/1.0)";
const DEFAULT_WAIT_MS = 8000;
const DEFAULT_MAX_CHARS = 6000;
const MAX_CHARS_LIMIT = 20000;
const MAX_REDIRECTS = 5;
const RENDER_TIMEOUT_MS = 45000;

// ---------------------------------------------------------------- browser lookup

async function exists(path: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
	try {
		await access(path, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export type FindBrowserOptions = {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	home?: string;
	checkExists?: (path: string) => Promise<boolean>;
};

const MAC_APPS = [
	"Google Chrome.app/Contents/MacOS/Google Chrome",
	"Chromium.app/Contents/MacOS/Chromium",
	"Brave Browser.app/Contents/MacOS/Brave Browser",
	"Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	"Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
	"Vivaldi.app/Contents/MacOS/Vivaldi",
];

const POSIX_NAMES = [
	"google-chrome-stable",
	"google-chrome",
	"chromium",
	"chromium-browser",
	"brave-browser",
	"brave",
	"microsoft-edge-stable",
	"microsoft-edge",
	"vivaldi-stable",
	"vivaldi",
];

const WINDOWS_APPS = [
	"Google\\Chrome\\Application\\chrome.exe",
	"Chromium\\Application\\chrome.exe",
	"BraveSoftware\\Brave-Browser\\Application\\brave.exe",
	"Microsoft\\Edge\\Application\\msedge.exe",
	"Vivaldi\\Application\\vivaldi.exe",
];

const WINDOWS_NAMES = [
	"chrome.exe",
	"chromium.exe",
	"brave.exe",
	"msedge.exe",
	"vivaldi.exe",
];

function pathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
	const raw = env.PATH ?? env.Path ?? "";
	const sep = platform === "win32" ? ";" : ":";
	return raw.split(sep).map((dir) => dir.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

function unique(items: string[]): string[] {
	return [...new Set(items)];
}

export async function findBrowser(options: FindBrowserOptions = {}): Promise<string | undefined> {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const check = options.checkExists ?? ((p: string) => exists(p, platform));
	const pathImpl = platform === "win32" ? win32 : posix;

	const override = env.PI_RENDER_BROWSER?.trim();
	if (override) {
		if (override.includes("/") || override.includes("\\")) {
			return (await check(override)) ? override : undefined;
		}
		for (const dir of pathEntries(env, platform)) {
			const candidate = pathImpl.join(dir, override);
			if (await check(candidate)) return candidate;
		}
		return (await check(override)) ? override : undefined;
	}

	const candidates: string[] = [];

	if (platform === "darwin") {
		candidates.push(
			...MAC_APPS.map((rel) => posix.join("/Applications", rel)),
			...MAC_APPS.map((rel) => posix.join(home, "Applications", rel)),
		);
		for (const dir of pathEntries(env, platform)) {
			for (const name of POSIX_NAMES) candidates.push(posix.join(dir, name));
		}
	} else if (platform === "win32") {
		const roots = unique(
			[
				env.PROGRAMFILES ?? "C:\\Program Files",
				env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
				env.LOCALAPPDATA,
			].filter((v): v is string => Boolean(v)),
		);
		for (const root of roots) {
			for (const rel of WINDOWS_APPS) candidates.push(win32.join(root, rel));
		}
		for (const dir of pathEntries(env, platform)) {
			for (const name of WINDOWS_NAMES) candidates.push(win32.join(dir, name));
		}
	} else {
		const dirs = unique([...pathEntries(env, platform), "/usr/bin", "/usr/local/bin", "/snap/bin"]);
		for (const dir of dirs) {
			for (const name of POSIX_NAMES) candidates.push(posix.join(dir, name));
		}
	}

	for (const candidate of unique(candidates)) {
		if (await check(candidate)) return candidate;
	}
	return undefined;
}

// ---------------------------------------------------------------- address guard

type Range = { base: number; mask: number };

function range(cidr: string): Range {
	const [ip, bitsText] = cidr.split("/");
	const bits = Number(bitsText);
	const octets = ip.split(".").map(Number);
	const base = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
	const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
	return { base, mask };
}

const BLOCKED_V4 = [
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
	"192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
	"224.0.0.0/4", "240.0.0.0/4",
].map(range);

function ipv4ToInt(address: string): number | undefined {
	const parts = address.split(".").map(Number);
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined;
	return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isBlockedV4(address: string): boolean {
	const value = ipv4ToInt(address);
	if (value === undefined) return true;
	return BLOCKED_V4.some(({ base, mask }) => ((value & mask) >>> 0) === base);
}

/** Parse an IPv6 address into its 16 bytes; `undefined` when malformed. */
function ipv6ToBytes(address: string): number[] | undefined {
	let text = address.toLowerCase();
	if (text.includes("%")) text = text.slice(0, text.indexOf("%"));
	let embeddedV4: number[] | undefined;
	const lastColon = text.lastIndexOf(":");
	if (text.includes(".") && lastColon >= 0) {
		const v4 = ipv4ToInt(text.slice(lastColon + 1));
		if (v4 === undefined) return undefined;
		embeddedV4 = [(v4 >>> 24) & 255, (v4 >>> 16) & 255, (v4 >>> 8) & 255, v4 & 255];
		text = text.slice(0, lastColon + 1) + "0:0";
	}
	const halves = text.split("::");
	if (halves.length > 2) return undefined;
	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const groups = [...left, ...right].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : Number.NaN));
	if (groups.some(Number.isNaN)) return undefined;
	const missing = 8 - groups.length;
	if (missing < 0 || (halves.length === 1 && missing !== 0)) return undefined;
	const full = [...left.map((g) => parseInt(g, 16)), ...new Array(halves.length === 2 ? missing : 0).fill(0),
		...right.map((g) => parseInt(g, 16))];
	const bytes: number[] = [];
	for (const group of full) bytes.push((group >> 8) & 255, group & 255);
	if (embeddedV4) bytes.splice(12, 4, ...embeddedV4);
	return bytes;
}

function matchesPrefix(bytes: number[], prefix: number[], bits: number): boolean {
	for (let i = 0; i < bits; i += 8) {
		const shift = Math.min(8, bits - i);
		const mask = (0xff << (8 - shift)) & 0xff;
		if ((bytes[i / 8] & mask) !== (prefix[i / 8] & mask)) return false;
	}
	return true;
}

function isBlockedV6(address: string): boolean {
	const bytes = ipv6ToBytes(address);
	if (!bytes) return true;
	const all = (n: number) => new Array(16).fill(n);
	if (matchesPrefix(bytes, all(0), 128) || matchesPrefix(bytes, [...all(0).slice(0, 15), 1], 128)) return true; // :: and ::1
	if (matchesPrefix(bytes, [0xfc], 7) || matchesPrefix(bytes, [0xfe, 0x80], 10) || matchesPrefix(bytes, [0xff], 8)) return true;
	// IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): judge the embedded IPv4 address.
	if (matchesPrefix(bytes, [...all(0).slice(0, 10), 0xff, 0xff], 96) || matchesPrefix(bytes, [0, 0x64, 0xff, 0x9b], 96)) {
		return isBlockedV4(bytes.slice(12).join("."));
	}
	return false;
}

export function isBlockedAddress(address: string): boolean {
	return isIP(address) === 6 ? isBlockedV6(address) : isBlockedV4(address);
}

const BLOCKED_SUFFIXES = /(\.|^)(localhost|local|internal|lan|corp|intranet|home\.arpa|test|invalid|example|onion)$/;

/** Validate a URL and refuse anything that points at a private or local network. */
export async function assertPublicUrl(raw: string): Promise<URL> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`"${raw}" is not a valid URL.`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Only http and https URLs are supported.");
	}
	if (url.username || url.password) {
		throw new Error("URLs with embedded credentials are not supported.");
	}
	const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
	if (isIP(host) === 0) {
		if (!host.includes(".")) throw new Error(`Refusing to fetch non-public host "${host}".`);
		if (BLOCKED_SUFFIXES.test(host)) throw new Error(`Refusing to fetch local host "${host}".`);
		let records;
		try {
			records = await lookup(host, { all: true, verbatim: true });
		} catch {
			throw new Error(`Could not resolve "${host}".`);
		}
		if (records.length === 0) throw new Error(`Could not resolve "${host}".`);
		if (records.some((r) => isBlockedAddress(r.address))) {
			throw new Error(`Refusing to fetch "${host}": it resolves to a private or local address.`);
		}
	} else if (isBlockedAddress(host)) {
		throw new Error(`Refusing to fetch private or local address "${host}".`);
	}
	return url;
}

// ---------------------------------------------------------------- fetching

type Target = { url: URL; contentType: string; status: number };

/** Follow redirects by hand so that every hop is checked against the address guard. */
async function resolveTarget(start: URL, signal: AbortSignal): Promise<Target> {
	let current = start;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		const res = await fetch(current, {
			redirect: "manual",
			signal,
			headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,*/*;q=0.5" },
		});
		const location = res.headers.get("location");
		const isRedirect = res.status >= 300 && res.status < 400 && location !== null;
		const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
		const status = res.status;
		await res.body?.cancel();
		if (!isRedirect) return { url: current, contentType, status };
		let next: URL;
		try {
			next = new URL(location, current);
		} catch {
			throw new Error("The page redirected to an invalid URL.");
		}
		current = await assertPublicUrl(next.href);
	}
	throw new Error(`The page redirected more than ${MAX_REDIRECTS} times.`);
}

async function renderWithBrowser(browser: string, target: URL, waitMs: number, signal: AbortSignal): Promise<string> {
	const profile = await mkdtemp(join(tmpdir(), "pi-web-render-"));
	const args = [
		"--headless=new",
		"--disable-gpu",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-extensions",
		"--disable-sync",
		"--disable-background-networking",
		"--disable-component-update",
		"--disable-default-apps",
		"--no-service-autorun",
		"--mute-audio",
		"--hide-scrollbars",
		...(process.platform !== "win32" ? ["--password-store=basic"] : []),
		...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
		`--user-data-dir=${profile}`,
		`--virtual-time-budget=${waitMs}`,
		"--dump-dom",
		target.href,
	];
	const child = spawn(browser, args, { stdio: ["ignore", "pipe", "pipe"] });
	let out = "";
	let err = "";
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		out += chunk;
	});
	child.stderr.on("data", (chunk: string) => {
		err = (err + chunk).slice(-2000);
	});
	const stop = () => {
		if (!child.killed) {
			try {
				child.kill("SIGKILL");
			} catch {
				// Process already exited.
			}
		}
	};
	const timer = setTimeout(stop, RENDER_TIMEOUT_MS);
	signal.addEventListener("abort", stop);
	try {
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("close", () => resolve());
		});
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", stop);
		stop();
		await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
	}
	signal.throwIfAborted();
	if (child.exitCode !== 0 && out.length < 100) {
		throw new Error(`The browser could not render the page (exit ${child.exitCode}). ${err.trim().slice(-300)}`);
	}
	const startOfDom = out.search(/<!doctype|<html/i);
	return startOfDom >= 0 ? out.slice(startOfDom) : out;
}

// ---------------------------------------------------------------- HTML to text

const ENTITIES: Record<string, string> = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "\u00a9", reg: "\u00ae",
	trade: "\u2122", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019",
	ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab", raquo: "\u00bb", times: "\u00d7", deg: "\u00b0",
	middot: "\u00b7", bull: "\u2022", dagger: "\u2020", sect: "\u00a7", para: "\u00b6", euro: "\u20ac",
	pound: "\u00a3", yen: "\u00a5", cent: "\u00a2", plusmn: "\u00b1", ne: "\u2260", le: "\u2264", ge: "\u2265",
	larr: "\u2190", rarr: "\u2192", prime: "\u2032", frac12: "\u00bd", szlig: "\u00df", agrave: "\u00e0",
};

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
		if (body[0] === "#") {
			const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		}
		return ENTITIES[body.toLowerCase()] ?? whole;
	});
}

const NOISE = /<(script|style|svg|noscript|template|iframe|canvas|nav|aside|footer|header|button|form|input|select|textarea|dialog|video|audio)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

const textLength = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
const stripTags = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function absolute(href: string, base: string): string | undefined {
	try {
		const url = new URL(decodeEntities(href), base);
		if (!/^https?:$/.test(url.protocol)) return undefined;
		return url.href;
	} catch {
		return undefined;
	}
}

/** Turn a rendered DOM into compact, Markdown-like text, keeping the main content and its links. */
export function extractText(dom: string, baseUrl: string): { title: string; text: string } {
	const title = stripTags(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(dom)?.[1] ?? "");
	let root = dom;
	const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(dom);
	const article = /<article\b[^>]*>([\s\S]*)<\/article>/i.exec(dom);
	if (main && textLength(main[1]) >= 200) root = main[1];
	else if (article && textLength(article[1]) >= 200) root = article[1];
	else root = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(dom)?.[1] ?? dom;

	let previous: string;
	do {
		previous = root;
		root = root.replace(NOISE, " ");
	} while (root !== previous);

	let text = root;
	text = text.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, code: string) =>
		`\n\n\`\`\`\n${stripTags(code)}\n\`\`\`\n\n`);
	text = text.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, body: string) =>
		`\n\n${"#".repeat(Number(level))} ${stripTags(body)}\n\n`);
	text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_whole, attrs: string, body: string) => {
		const label = stripTags(body);
		if (!label) return " ";
		const href = /\bhref\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /\bhref\s*=\s*'([^']*)'/i.exec(attrs)?.[1];
		const target = href ? absolute(href, baseUrl) : undefined;
		return target && target !== label ? `[${label}](${target})` : label;
	});
	text = text
		.replace(/<li\b[^>]*>/gi, "\n- ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(td|th)>/gi, " | ")
		.replace(/<\/(p|div|section|article|ul|ol|table|tr|blockquote|figure|figcaption|dl|dt|dd|details|summary|main|h[1-6])>/gi, "\n\n")
		.replace(/<[^>]+>/g, " ");
	text = decodeEntities(text)
		.replace(/[ \t\u00a0]+/g, " ")
		.replace(/ ?\n ?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { title, text };
}

// ---------------------------------------------------------------- entry point

export type RenderParams = { url: string; max_chars?: number; wait_ms?: number };

export async function fetchRendered(params: RenderParams, signal?: AbortSignal): Promise<string> {
	const activeSignal = signal ?? new AbortController().signal;
	const started = await assertPublicUrl(params.url);
	const target = await resolveTarget(started, activeSignal);
	const status = target.status >= 400 ? `**Status:** HTTP ${target.status}\n` : "";
	if (target.contentType && !/text\/html|application\/xhtml\+xml/.test(target.contentType)) {
		return `**URL:** ${target.url.href}\n${status}Not an HTML page (content type: ${target.contentType.split(";")[0]}). Use web_fetch for this URL.`;
	}
	const browser = await findBrowser();
	if (!browser) {
		return "No Chromium-based browser (Chrome, Chromium, Brave, Edge, Vivaldi) was found. Set PI_RENDER_BROWSER to its executable path.";
	}
	const waitMs = clamp(params.wait_ms, 1000, 20000) ?? DEFAULT_WAIT_MS;
	const maxChars = clamp(params.max_chars, 500, MAX_CHARS_LIMIT) ?? DEFAULT_MAX_CHARS;
	const dom = await renderWithBrowser(browser, target.url, waitMs, activeSignal);
	const { title, text } = extractText(dom, target.url.href);
	if (text.length < 40) {
		return `**URL:** ${target.url.href}\n${status}The browser rendered no readable text. The site may block automated browsers, require a login, or need a longer wait (try wait_ms).`;
	}
	const from = target.url.href !== started.href ? ` (arrived via redirects from ${started.href})` : "";
	const shown = text.length > maxChars ? `${text.slice(0, maxChars).replace(/\n?\S*$/, "")}\n\n[Truncated: showing about ${maxChars} of ${text.length} characters. Pass a larger max_chars (up to ${MAX_CHARS_LIMIT}) for more.]` : text;
	return `**Fetched:** ${target.url.href}${from}\n**Title:** ${title}\n**Rendered with:** headless browser, no login or stored cookies\n${status}\n${shown}`;
}

function clamp(value: number | undefined, low: number, high: number): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(high, Math.max(low, Math.round(value))) : undefined;
}
