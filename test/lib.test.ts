import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertPublicUrl, decodeEntities, extractText, findBrowser, isBlockedAddress } from "../extensions/web-fetch-rendered/lib.ts";

describe("findBrowser", () => {
	it("detects macOS Chromium apps in /Applications", async () => {
		const target = "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
		const found = await findBrowser({
			platform: "darwin",
			env: { PATH: "/usr/bin" },
			home: "/Users/test",
			checkExists: async (p) => p === target,
		});
		assert.equal(found, target);
	});

	it("detects Linux browsers on PATH", async () => {
		const target = "/usr/local/bin/chromium";
		const found = await findBrowser({
			platform: "linux",
			env: { PATH: "/usr/local/bin:/usr/bin" },
			home: "/home/test",
			checkExists: async (p) => p === target,
		});
		assert.equal(found, target);
	});

	it("detects Windows browsers under Program Files and LocalAppData", async () => {
		const target = "C:\\Users\\Test\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
		const found = await findBrowser({
			platform: "win32",
			env: {
				PROGRAMFILES: "C:\\Program Files",
				"PROGRAMFILES(X86)": "C:\\Program Files (x86)",
				LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
				PATH: "C:\\Windows\\System32",
			},
			home: "C:\\Users\\Test",
			checkExists: async (p) => p === target,
		});
		assert.equal(found, target);
	});

	it("honors PI_RENDER_BROWSER explicit path", async () => {
		const custom = "/opt/custom/chrome";
		const found = await findBrowser({
			platform: "linux",
			env: { PI_RENDER_BROWSER: custom, PATH: "/usr/bin" },
			checkExists: async (p) => p === custom,
		});
		assert.equal(found, custom);
	});

	it("resolves bare PI_RENDER_BROWSER binary name via PATH", async () => {
		const found = await findBrowser({
			platform: "linux",
			env: { PI_RENDER_BROWSER: "chromium-browser", PATH: "/opt/bin:/usr/bin" },
			checkExists: async (p) => p === "/opt/bin/chromium-browser",
		});
		assert.equal(found, "/opt/bin/chromium-browser");
	});

	it("returns undefined when PI_RENDER_BROWSER does not exist", async () => {
		const found = await findBrowser({
			platform: "darwin",
			env: { PI_RENDER_BROWSER: "/nonexistent/chrome" },
			checkExists: async () => false,
		});
		assert.equal(found, undefined);
	});
});

describe("isBlockedAddress", () => {
	it("blocks private, loopback, link-local, and reserved IPv4 addresses", () => {
		for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0"]) {
			assert.equal(isBlockedAddress(ip), true, `expected ${ip} to be blocked`);
		}
	});

	it("allows public IPv4 addresses", () => {
		for (const ip of ["1.1.1.1", "8.8.8.8", "93.184.216.34"]) {
			assert.equal(isBlockedAddress(ip), false, `expected ${ip} to be allowed`);
		}
	});

	it("blocks loopback, ULA, link-local, and IPv4-mapped/NAT64 private IPv6 addresses", () => {
		for (const ip of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::10.0.0.1"]) {
			assert.equal(isBlockedAddress(ip), true, `expected ${ip} to be blocked`);
		}
	});

	it("allows public IPv6 addresses", () => {
		for (const ip of ["2606:2800:220:1:248:1893:25c8:1946", "::ffff:1.1.1.1"]) {
			assert.equal(isBlockedAddress(ip), false, `expected ${ip} to be allowed`);
		}
	});
});

describe("assertPublicUrl", () => {
	it("rejects non-http(s), credentials, local suffixes, and private IPs", async () => {
		const badUrls = [
			"file:///etc/passwd",
			"javascript:alert(1)",
			"https://user:pass@1.1.1.1/",
			"http://localhost:8989/",
			"http://printer.local/",
			"http://intranet/",
			"http://127.0.0.1:8080/",
			"http://[::1]/",
			"http://169.254.169.254/latest/meta-data/",
		];
		for (const url of badUrls) {
			await assert.rejects(() => assertPublicUrl(url), `expected ${url} to be rejected`);
		}
	});

	it("accepts public IP URLs", async () => {
		const parsed = await assertPublicUrl("https://1.1.1.1/docs");
		assert.equal(parsed.href, "https://1.1.1.1/docs");
	});
});

describe("decodeEntities & extractText", () => {
	it("decodes named, decimal, and hex HTML entities", () => {
		assert.equal(decodeEntities("Tom &amp; Jerry &#8212; &#x20AC;10 &nbsp;ok"), "Tom & Jerry — €10  ok");
	});

	it("extracts main content, strips noise, and resolves relative links", () => {
		const dom = `<!doctype html>
		<html>
			<head><title>Sample &amp; Title</title><style>.x{color:red}</style></head>
			<body>
				<nav><a href="/home">Nav noise</a></nav>
				<main>
					<h1>Welcome</h1>
					<p>This is a sufficiently long main content section designed to exceed two hundred characters so that the extractor prefers the main element over the whole body while converting headings, lists, code blocks, and <a href="/docs/start">relative links</a> cleanly.</p>
					<ul><li>First item</li><li>Second item</li></ul>
					<pre>const x = 1 &lt; 2;</pre>
					<script>window.__ignored = true;</script>
				</main>
				<footer>Footer noise</footer>
			</body>
		</html>`;
		const { title, text } = extractText(dom, "https://example.org/app/");
		assert.equal(title, "Sample & Title");
		assert.match(text, /# Welcome/);
		assert.match(text, /\[relative links\]\(https:\/\/example\.org\/docs\/start\)/);
		assert.match(text, /- First item/);
		assert.match(text, /```\nconst x = 1 < 2;\n```/);
		assert.doesNotMatch(text, /Nav noise/);
		assert.doesNotMatch(text, /Footer noise/);
		assert.doesNotMatch(text, /__ignored/);
	});
});
