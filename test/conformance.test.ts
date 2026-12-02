/**
 * Contract conformance: the shared ShippingProvider suite from emdash-niaga-commerce-contracts/conformance, run
 * against an in-memory Biteship API, with and without the label PDF capability. Below it, the Biteship-specific rules
 * the shared suite leaves to each provider.
 */
import { isCompatible, SHIPMENT_STATUSES, type ProviderRuntime, type ShippingProvider } from "emdash-niaga-commerce-contracts";
import { describeShippingProviderConformance } from "emdash-niaga-commerce-contracts/conformance";
import { describe, expect, it } from "vitest";

import { BITESHIP_CONTRACT_RANGE, createBiteshipProvider } from "../src/provider.js";
import { BITESHIP_STATUS } from "../src/status.js";
import { fakeBiteship } from "./fake-biteship.js";
import { runtime, strictFetch, TEST_KEY, webhook } from "./helpers.js";

const failing = (status: number): ProviderRuntime["fetch"] => () =>
	Promise.resolve(new Response(JSON.stringify({ success: false, error: `HTTP ${status}` }), { status }));

const delivery = JSON.stringify({ event: "order.status", order_id: "fake00000000000000000001", courier_waybill_id: "WYB-1", status: "picked", updated_at: "2026-12-02T15:00:00+07:00" });

for (const [name, provider] of [
	["Biteship", createBiteshipProvider()],
	["Biteship with label PDF", createBiteshipProvider({ carrierLabelPdf: true })],
] as [string, ShippingProvider][]) {
	describe(name, () => {
		const header = provider.webhookHeaders[0]!;
		describeShippingProviderConformance({ describe, it }, {
			provider,
			runtime: () => runtime({ fetch: fakeBiteship(TEST_KEY) }),
			failingRuntime: (status) => runtime({ fetch: failing(status) }),
			unconfiguredRuntime: () => ({ ...runtime({ fetch: failing(500) }), credentials: {} }),
			areaQuery: "Coblong",
			webhooks: () => ({
				valid: webhook(delivery, { [header]: "s3cret" }),
				forged: [webhook(delivery, { [header]: "guess" }), webhook(delivery), webhook(delivery, { "x-other": "s3cret" })],
			}),
		});
	});
}

describe("Biteship-specific contract rules", () => {
	it("maps every Biteship status into the contract's ShipmentStatus list", () => {
		for (const [raw, info] of Object.entries(BITESHIP_STATUS)) expect(SHIPMENT_STATUSES, raw).toContain(info.status);
	});

	it("offers carrierLabelPdf() only with the capability, and declares native idempotency on reference_id", () => {
		expect(createBiteshipProvider().carrierLabelPdf).toBeUndefined();
		expect(typeof createBiteshipProvider({ carrierLabelPdf: true }).carrierLabelPdf).toBe("function");
		expect(createBiteshipProvider().capabilities).toMatchObject({ nativeIdempotency: true, international: false, areaSearch: true, liveRates: true });
	});

	it("declares the contract range it was tested against, as a literal the registry accepts", () => {
		expect(BITESHIP_CONTRACT_RANGE).toBe("^0.3.0");
		expect(createBiteshipProvider().contract).toBe(BITESHIP_CONTRACT_RANGE);
		expect(isCompatible(BITESHIP_CONTRACT_RANGE)).toBe(true);
	});

	it("declares the Worker secret names core reads first", () => {
		expect(createBiteshipProvider().credentialFields.map((f) => [f.name, f.env, f.secret])).toEqual([
			["apiKey", "BITESHIP_API_KEY", true],
			["webhookSecret", "BITESHIP_WEBHOOK_SECRET", true],
		]);
	});

	it("a booking retried after its first attempt reached Biteship is a conflict, and a cancel frees the claim key", async () => {
		const p = createBiteshipProvider();
		const rt = runtime({ fetch: fakeBiteship(TEST_KEY) });
		const q = { origin: { name: "S", phone: "+6281200000001", line1: "Gudang", locality: "Tangerang", postalCode: "15335", country: "ID" }, destination: { name: "B", phone: "+6281234567890", line1: "Jl. Dago 1", locality: "Bandung", postalCode: "40132", country: "ID" } };
		const input = { idempotencyKey: "NG-1", orderCode: "NG-1", courierCode: "jne", serviceCode: "reg", ...q, items: [{ sku: "A", name: "A", quantity: 1, unitValue: { amount: 1000, currency: "IDR" }, weightGrams: 100 }], kind: "outbound" as const };
		const first = await p.book(rt, input);
		await expect(p.book(rt, input)).rejects.toMatchObject({ code: "conflict", options: { vendorCode: "reference_id_used" } });
		await p.cancel!(rt, first.providerShipmentId, "change_courier");
		await expect(p.book(rt, input)).resolves.toMatchObject({ status: "confirmed" });
	});

	it("label data never carries a price", async () => {
		const p = createBiteshipProvider();
		const rt = runtime({ fetch: fakeBiteship(TEST_KEY) });
		const booking = await p.book(rt, {
			idempotencyKey: "NG-2", orderCode: "NG-2", courierCode: "jne", serviceCode: "reg",
			origin: { name: "S", phone: "+6281200000001", line1: "Gudang", locality: "Tangerang", postalCode: "15335", country: "ID" },
			destination: { name: "B", phone: "+6281234567890", line1: "Jl. Dago 1", locality: "Bandung", postalCode: "40132", country: "ID" },
			items: [{ sku: "A", name: "A", quantity: 1, unitValue: { amount: 98765, currency: "IDR" }, weightGrams: 100 }],
			kind: "outbound",
		});
		const label = await p.labelData(rt, booking.providerShipmentId);
		expect(label).not.toHaveProperty("price");
		expect(JSON.stringify(label)).not.toMatch(/18000|189000|98765/);
	});

	it("an empty install-test body verifies even before a secret is set, and yields only an ignored event", async () => {
		const p = createBiteshipProvider();
		const rt = { ...runtime({ fetch: strictFetch([]).fn }), credentials: {} };
		expect(await p.verifyWebhook(rt, webhook(""))).toEqual({ ok: true, trust: "token" });
		expect(p.parseWebhook(rt, webhook("")).map((e) => e.type)).toEqual(["ignored"]);
	});
});
