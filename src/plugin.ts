/**
 * Runtime entry (`emdash-niaga-shipping-biteship/runtime`). EmDash calls createPlugin(options) once per Worker; the
 * provider registers into the commerce registry (contracts registry on globalThis), so plugin order in astro.config
 * does not matter. Nothing here touches D1 or cloudflare:workers: core owns state and hands the provider its runtime.
 */
import { registerShippingProvider } from "emdash-niaga-commerce-contracts";
import { definePlugin } from "emdash";

import { PLUGIN_ID, PLUGIN_VERSION, type BiteshipPluginOptions } from "./descriptor.js";
import { createBiteshipProvider } from "./provider.js";
import { settingsSchema } from "./settings.js";

export function createPlugin(options: BiteshipPluginOptions = {}) {
	// override: a dev server reload calls createPlugin again in the same isolate.
	registerShippingProvider(createBiteshipProvider(options), { override: true });
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		displayName: "Niaga Shipping: Biteship",
		description: "Live courier rates, booking, labels and tracking through Biteship.",
		capabilities: [],
		allowedHosts: ["api.biteship.com"],
		admin: { settingsSchema },
	});
}

export default createPlugin;
