/**
 * Biteship webhooks: order.status, order.waybill_id and order.price.
 *
 * Trust: Biteship signs nothing. The dashboard lets the store set one extra header ("Signature Key" is the header
 * name, "Signature Secret" its value), so a matching header proves the sender, not the body: the verdict is `token`.
 * Retries are off by default in the Biteship dashboard and must be switched on; a retry carries the same
 * X-Biteship-Delivery-Id. When a webhook is added, Biteship sends an install test with an empty body (not even "{}")
 * that must get a 2xx, so an empty body is accepted and yields one ignored event.
 *
 * Event ids follow FaRaQueen (lib/webhooks.ts) so replays dedupe in core: type, order id, status and the update time
 * (or the waybill, or a stable hash of the body).
 */
import {
	constantTimeEqual,
	ProviderError,
	stableHash,
	type Money,
	type ProviderRuntime,
	type RawWebhook,
	type ShippingWebhookEvent,
	type WebhookVerdict,
} from "emdash-niaga-commerce-contracts";

import type { Json } from "./client.js";
import { toShipmentStatus } from "./status.js";

export const DEFAULT_WEBHOOK_HEADER = "x-niaga-signature";
export const DELIVERY_ID_HEADER = "x-biteship-delivery-id";

export function verifyBiteshipWebhook(rt: Pick<ProviderRuntime, "credentials">, webhook: RawWebhook, header: string): WebhookVerdict {
	if (!webhook.rawBody.trim()) return { ok: true, trust: "token" };
	const secret = rt.credentials?.webhookSecret ?? "";
	if (!secret) return { ok: false, reason: "not_configured" };
	const got = webhook.headers[header.toLowerCase()];
	if (typeof got !== "string" || !got) return { ok: false, reason: "missing_signature" };
	return constantTimeEqual(got, secret) ? { ok: true, trust: "token" } : { ok: false, reason: "bad_signature" };
}

const iso = (v: unknown, fallback: string): string => {
	if (typeof v !== "string" || !v.trim()) return fallback;
	const t = Date.parse(v);
	return Number.isNaN(t) ? fallback : new Date(t).toISOString();
};

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function parseBiteshipWebhook(webhook: RawWebhook): ShippingWebhookEvent[] {
	const raw = webhook.rawBody;
	if (!raw.trim()) return [{ type: "ignored", eventId: "biteship:install_test", providerEventType: "install_test" }];
	let body: Json;
	try {
		body = JSON.parse(raw);
	} catch {
		throw new ProviderError("biteship", "invalid_request", "webhook body is not JSON");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("biteship", "invalid_request", "webhook body is not an object");

	const type = String(body.event ?? "unknown");
	const orderId = text(body.order_id);
	if (!orderId) return [{ type: "ignored", eventId: `biteship:${type}:none:${stableHash(raw)}`, providerEventType: type }];
	const waybill = text(body.courier_waybill_id);
	const trackingUrl = text(body.courier_link);
	const waybillEvent = (): ShippingWebhookEvent[] =>
		waybill
			? [{ type: "shipment.waybill", eventId: `biteship:order.waybill_id:${orderId}:${waybill}`, providerShipmentId: orderId, waybill, ...(trackingUrl ? { trackingUrl } : {}) }]
			: [];

	if (type === "order.status") {
		const providerStatus = String(body.status ?? "").trim().toLowerCase();
		const status = toShipmentStatus(providerStatus);
		const eventId = `biteship:${type}:${orderId}:${providerStatus}:${text(body.updated_at) ?? waybill ?? stableHash(raw)}`;
		const statusEvent: ShippingWebhookEvent = status
			? { type: "shipment.status", eventId, providerShipmentId: orderId, status, providerStatus, at: iso(body.updated_at, webhook.receivedAt) }
			: { type: "ignored", eventId, providerEventType: `${type}:${providerStatus || "empty"}` };
		return [statusEvent, ...waybillEvent()];
	}
	if (type === "order.waybill_id") {
		const events = waybillEvent();
		return events.length ? events : [{ type: "ignored", eventId: `biteship:${type}:${orderId}:${stableHash(raw)}`, providerEventType: type }];
	}
	if (type === "order.price") {
		// "shippment_fee" is Biteship's spelling.
		const amount = Math.round(Number(body.price ?? body.shippment_fee));
		const price: Money | null = Number.isFinite(amount) && amount > 0 ? { amount, currency: "IDR" } : null;
		return price
			? [{ type: "shipment.price", eventId: `biteship:${type}:${orderId}:${amount}`, providerShipmentId: orderId, price }, ...waybillEvent()]
			: [{ type: "ignored", eventId: `biteship:${type}:${orderId}:${stableHash(raw)}`, providerEventType: type }];
	}
	return [{ type: "ignored", eventId: `biteship:${type}:${orderId}:${stableHash(raw)}`, providerEventType: type }];
}
