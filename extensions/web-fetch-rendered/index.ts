/**
 * Pi tool: `web_fetch_rendered`.
 *
 * Companion to the SearXNG-backed `web_search` / `web_fetch` tools: renders a page with a real
 * (headless, throwaway-profile) browser so JavaScript-only sites can be read, entirely locally.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fetchRendered } from "./lib.ts";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_fetch_rendered",
		label: "Fetch (rendered)",
		description:
			"Fetch a web page with a real headless browser, so JavaScript-only sites are rendered, and return its readable text. "
			+ "Takes a few seconds and works entirely on this machine. Use it when web_fetch returns no readable content, "
			+ "an empty app shell, or when the site is known to be a JavaScript app.",
		parameters: Type.Object({
			url: Type.String({ description: "The http(s) URL of the page to render" }),
			max_chars: Type.Optional(
				Type.Number({ minimum: 500, maximum: 20000, description: "Maximum characters of text to return (default 6000)" }),
			),
			wait_ms: Type.Optional(
				Type.Number({ minimum: 1000, maximum: 20000, description: "How long to let the page run before reading it (default 8000)" }),
			),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				return { content: [{ type: "text", text: await fetchRendered(params, signal) }], details: {} };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Error: ${message}` }], isError: true, details: {} };
			}
		},
	});
}
