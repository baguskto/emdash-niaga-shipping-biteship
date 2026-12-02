/**
 * Build-time descriptor, evaluated by the site's astro.config.mjs in Node. It must not import runtime-only modules,
 * so the runtime lives in plugin.ts and EmDash reaches it through `entrypoint`.
 */
import type { PluginDescriptor } from "emdash";

import type { BiteshipOptions } from "./provider.js";

export const PLUGIN_ID = "niaga-shipping-biteship";
export const PLUGIN_VERSION = "0.1.0";

/** Options given in astro.config.mjs. Only build-time facts: secrets and store data live in settings. */
export type BiteshipPluginOptions = Omit<BiteshipOptions, "baseUrl">;

export function niagaShippingBiteship(options: BiteshipPluginOptions = {}): PluginDescriptor<BiteshipPluginOptions> {
	return {
		id: PLUGIN_ID,
		displayName: "Niaga Shipping: Biteship",
		description: "Live courier rates, booking, labels and tracking through Biteship.",
		version: PLUGIN_VERSION,
		format: "native",
		entrypoint: "emdash-niaga-shipping-biteship/runtime",
		options,
	};
}
