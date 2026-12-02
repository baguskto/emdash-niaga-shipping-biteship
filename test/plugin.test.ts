/** The EmDash wiring: descriptor for astro.config, createPlugin registering the provider, the settings form. */
import { registry } from "emdash-niaga-commerce-contracts";
import { describe, expect, it } from "vitest";

import { niagaShippingBiteship, PLUGIN_ID } from "../src/descriptor.js";
import { createPlugin } from "../src/plugin.js";
import { settingsSchema } from "../src/settings.js";

describe("EmDash plugin", () => {
	it("describes a native plugin whose runtime entry is the package's ./runtime export", () => {
		expect(niagaShippingBiteship({ carrierLabelPdf: true })).toMatchObject({
			id: "niaga-shipping-biteship",
			format: "native",
			entrypoint: "emdash-niaga-shipping-biteship/runtime",
			options: { carrierLabelPdf: true },
		});
	});

	it("createPlugin registers the Biteship provider and declares the settings form", () => {
		const plugin = createPlugin({ carrierLabelPdf: true, webhookHeader: "X-Store-Signature" });
		expect(plugin.id).toBe(PLUGIN_ID);
		expect(plugin.allowedHosts).toEqual(["api.biteship.com"]);
		expect(plugin.admin.settingsSchema).toBe(settingsSchema);
		const p = registry().shipping.get("biteship")!;
		expect(p.capabilities.carrierLabelPdf).toBe(true);
		expect(p.webhookHeaders[0]).toBe("x-store-signature");
		// A second call (dev reload) replaces the provider instead of throwing.
		createPlugin();
		expect(registry().shipping.get("biteship")!.capabilities.carrierLabelPdf).toBe(false);
	});

	it("keeps both credentials as encrypted secret fields and offers test and live modes", () => {
		expect(settingsSchema.apiKey.type).toBe("secret");
		expect(settingsSchema.webhookSecret.type).toBe("secret");
		expect(settingsSchema.mode.options.map((o) => o.value)).toEqual(["test", "live"]);
		expect(Object.keys(settingsSchema)).toEqual(expect.arrayContaining(["couriers", "services", "originAddress", "originAreaId", "originPostalCode"]));
	});
});
