/**
 * The adapter half of FaRaQueen test/shipping-webhook.test.ts: install test, signature header, status events in order,
 * replay ids, the waybill event. Order state, timelines and return cases moved to core with the database.
 */
import { ProviderError } from "emdash-niaga-commerce-contracts";
import { describe, expect, it } from "vitest";

import { createBiteshipProvider } from "../src/provider.js";
import { movesForward } from "../src/status.js";
import { NOW, runtime, strictFetch, webhook } from "./helpers.js";

const ORDER = "6745bf0e6b4f2c0012ab34cd";
const provider = createBiteshipProvider({ webhookHeader: "X-FQ-Signature" });
const rt = runtime({ fetch: strictFetch([]).fn });
const signed = (body: Record<string, unknown>) => webhook(JSON.stringify(body), { "x-fq-signature": "s3cret" });
const status = (s: string, at?: string, extra: Record<string, unknown> = {}) =>
	signed({ event: "order.status", order_id: ORDER, courier_waybill_id: "JNE0012345678", status: s, ...(at ? { updated_at: at } : {}), ...extra });

describe("Biteship webhook verification", () => {
	it("declares the configured header (lower case) and the delivery id header", () => {
		expect(provider.webhookHeaders).toEqual(["x-fq-signature", "x-biteship-delivery-id"]);
		expect(createBiteshipProvider().webhookHeaders[0]).toBe("x-niaga-signature");
	});

	it("answers the dashboard install test (empty body) with an ok verdict and one ignored event", async () => {
		expect(await provider.verifyWebhook(rt, webhook(""))).toEqual({ ok: true, trust: "token" });
		expect(provider.parseWebhook(rt, webhook(""))).toEqual([{ type: "ignored", eventId: "biteship:install_test", providerEventType: "install_test" }]);
	});

	it("accepts the configured header as a token, never as a signature over the body", async () => {
		expect(await provider.verifyWebhook(rt, status("picked"))).toEqual({ ok: true, trust: "token" });
	});

	it("rejects deliveries without or with the wrong header, and refuses when no secret is configured", async () => {
		const body = JSON.stringify({ event: "order.status", order_id: ORDER, status: "picked" });
		expect(await provider.verifyWebhook(rt, webhook(body, { "x-fq-signature": "nope" }))).toEqual({ ok: false, reason: "bad_signature" });
		expect(await provider.verifyWebhook(rt, webhook(body, { "x-other": "s3cret" }))).toEqual({ ok: false, reason: "missing_signature" });
		expect(await provider.verifyWebhook({ ...rt, credentials: { apiKey: "k" } }, webhook(body, { "x-fq-signature": "s3cret" }))).toEqual({ ok: false, reason: "not_configured" });
	});
});

describe("Biteship webhook parsing", () => {
	it("moves through picked, dropping off and delivered with the courier's times in UTC", () => {
		const seq = [status("picked", "2026-11-28T13:00:00+07:00"), status("dropping_off", "2026-11-29T08:00:00+07:00"), status("delivered", "2026-11-29T12:00:00+07:00")];
		const events = seq.map((w) => provider.parseWebhook(rt, w)[0]);
		expect(events).toEqual([
			{ type: "shipment.status", eventId: `biteship:order.status:${ORDER}:picked:2026-11-28T13:00:00+07:00`, providerShipmentId: ORDER, status: "picked_up", providerStatus: "picked", at: "2026-11-28T06:00:00.000Z" },
			{ type: "shipment.status", eventId: `biteship:order.status:${ORDER}:dropping_off:2026-11-29T08:00:00+07:00`, providerShipmentId: ORDER, status: "out_for_delivery", providerStatus: "dropping_off", at: "2026-11-29T01:00:00.000Z" },
			{ type: "shipment.status", eventId: `biteship:order.status:${ORDER}:delivered:2026-11-29T12:00:00+07:00`, providerShipmentId: ORDER, status: "delivered", providerStatus: "delivered", at: "2026-11-29T05:00:00.000Z" },
		]);
	});

	it("a replay yields the same event ids, so core records it once; a late picked does not move a delivered parcel", () => {
		const a = provider.parseWebhook(rt, status("delivered", "2026-11-29T12:00:00+07:00"));
		const b = provider.parseWebhook(rt, status("delivered", "2026-11-29T12:00:00+07:00"));
		expect(b.map((e) => e.eventId)).toEqual(a.map((e) => e.eventId));
		expect(movesForward("delivered", "picked")).toBe(false);
	});

	it("without updated_at (Biteship's documented payload) the id falls back to the waybill, and the time to receipt", () => {
		const [e] = provider.parseWebhook(rt, status("picked"));
		expect(e).toMatchObject({ eventId: `biteship:order.status:${ORDER}:picked:JNE0012345678`, at: NOW });
	});

	it("emits the waybill with a status event and from an order.waybill_id event, with one shared id", () => {
		const fromStatus = provider.parseWebhook(rt, status("allocated", undefined, { courier_waybill_id: "JNE-NEW-123", courier_link: "https://track.example/1" }));
		const fromWaybill = provider.parseWebhook(rt, signed({ event: "order.waybill_id", order_id: ORDER, courier_waybill_id: "JNE-NEW-123", status: "allocated" }));
		expect(fromStatus[1]).toEqual({ type: "shipment.waybill", eventId: `biteship:order.waybill_id:${ORDER}:JNE-NEW-123`, providerShipmentId: ORDER, waybill: "JNE-NEW-123", trackingUrl: "https://track.example/1" });
		expect(fromWaybill).toEqual([{ type: "shipment.waybill", eventId: `biteship:order.waybill_id:${ORDER}:JNE-NEW-123`, providerShipmentId: ORDER, waybill: "JNE-NEW-123" }]);
	});

	it("maps returning parcels to returning and returned (core opens the failed-delivery case)", () => {
		expect(provider.parseWebhook(rt, status("return_in_transit", "2026-11-30T13:00:00+07:00"))[0]).toMatchObject({ status: "returning" });
		expect(provider.parseWebhook(rt, status("returned", "2026-12-01T13:00:00+07:00"))[0]).toMatchObject({ status: "returned" });
	});

	it("reads the actual price from order.price, including Biteship's shippment_fee spelling", () => {
		expect(provider.parseWebhook(rt, signed({ event: "order.price", order_id: ORDER, price: 21000, shippment_fee: 18000, status: "picked" }))[0]).toEqual({
			type: "shipment.price",
			eventId: `biteship:order.price:${ORDER}:21000`,
			providerShipmentId: ORDER,
			price: { amount: 21000, currency: "IDR" },
		});
		expect(provider.parseWebhook(rt, signed({ event: "order.price", order_id: ORDER, shippment_fee: 18000 }))[0]).toMatchObject({ price: { amount: 18000 } });
		expect(provider.parseWebhook(rt, signed({ event: "order.price", order_id: ORDER, price: 0 }))[0]).toMatchObject({ type: "ignored" });
	});

	it("ignores unknown statuses, unknown events and bodies without an order id, with stable ids", () => {
		expect(provider.parseWebhook(rt, status("sorting_center", "2026-11-28T13:00:00+07:00"))[0]).toEqual({
			type: "ignored",
			eventId: `biteship:order.status:${ORDER}:sorting_center:2026-11-28T13:00:00+07:00`,
			providerEventType: "order.status:sorting_center",
		});
		const other = signed({ event: "order.something", order_id: ORDER });
		expect(provider.parseWebhook(rt, other)).toEqual(provider.parseWebhook(rt, other));
		expect(provider.parseWebhook(rt, other)[0]).toMatchObject({ type: "ignored", providerEventType: "order.something" });
		expect(provider.parseWebhook(rt, signed({ event: "order.status", status: "picked" }))[0]).toMatchObject({ type: "ignored" });
	});

	it("refuses a body that is not a JSON object", () => {
		expect(() => provider.parseWebhook(rt, webhook("{not json"))).toThrow(ProviderError);
		expect(() => provider.parseWebhook(rt, webhook("[1,2]"))).toThrow(ProviderError);
	});
});
