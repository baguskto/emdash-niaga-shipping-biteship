/**
 * ShippingProvider for Biteship (https://biteship.com/id/docs). Stateless: every call gets core's ProviderRuntime
 * (injected fetch, credentials, settings, store locale) and maps Biteship's answer onto the contract. Ported from
 * FaRaQueen's providers/biteship.ts and the booking half of fulfillment.ts.
 *
 * What stays in core: the booking claim (one conditional INSERT before book(), FaRaQueen audit H4), rate caching,
 * the order state machine and the monotonic tracking rule. This adapter forwards core's idempotency key as Biteship's
 * reference_id (Biteship refuses a duplicate while the first order is live, so a lost response cannot double-book) and
 * cleans every text it sends, because Biteship answers 406 to markup or emoji.
 */
import {
	ProviderError,
	type Address,
	type Area,
	type BookInput,
	type Booking,
	type ConnectionCheck,
	type Money,
	type ParcelItem,
	type ProviderRuntime,
	type Rate,
	type RateQuery,
	type ShipmentStatus,
	type ShippingCapabilities,
	type ShippingProvider,
	type Tracking,
	type TrackingEvent,
} from "emdash-niaga-commerce-contracts";

import { request, type Json } from "./client.js";
import { labelDataFromOrder, type BiteshipLabelData } from "./labels.js";
import { apiKey, CREDENTIAL_ENV, keyMode, readSettings, type BiteshipSettings } from "./settings.js";
import { toShipmentStatus } from "./status.js";
import { cleanCourierText, cleanCut } from "./text.js";
import { DEFAULT_WEBHOOK_HEADER, DELIVERY_ID_HEADER, parseBiteshipWebhook, verifyBiteshipWebhook } from "./webhook.js";

export const PROVIDER_ID = "biteship";

/**
 * The contract version this adapter was written and tested against. A literal on purpose: reading CONTRACT_VERSION
 * from the installed contracts package would always match and defeat core's compatibility check.
 */
export const BITESHIP_CONTRACT_RANGE = "^0.3.0";

export interface BiteshipOptions {
	/**
	 * The store's Biteship plan includes the Shipping Label API (Grow and up). Turns on the `carrierLabelPdf`
	 * capability. Without the plan Biteship answers 422; own labels from the print station are the default.
	 */
	carrierLabelPdf?: boolean;
	/** Header name set as "Signature Key" on the Biteship webhook. Default "x-niaga-signature". */
	webhookHeader?: string;
	/** API base URL. Only for tests and proxies. */
	baseUrl?: string;
}

export interface CourierService {
	courierCode: string;
	courierName: string;
	serviceCode: string;
	serviceName: string;
	description?: string;
	serviceType: NonNullable<Rate["serviceType"]>;
	cashOnDelivery: boolean;
	eta?: Rate["eta"];
}

/** The contract plus Biteship extras core and the admin may use. */
export interface BiteshipProvider extends ShippingProvider {
	/** Live list of couriers and services the account can use, for the admin's courier filter. */
	listCouriers(rt: ProviderRuntime): Promise<CourierService[]>;
	labelData(rt: ProviderRuntime, providerShipmentId: string): Promise<BiteshipLabelData>;
}

const CANCEL_CODES = new Set(["change_courier", "pickup_delay", "change_address", "others"]);
/** Biteship's pricing service_type values onto the contract's coarser list. */
const SERVICE_TYPES: Record<string, NonNullable<Rate["serviceType"]>> = {
	standard: "standard",
	regular: "standard",
	economy: "standard",
	overnight: "express",
	express: "express",
	same_day: "same_day",
	instant: "instant",
	cargo: "cargo",
	trucking: "cargo",
	freight: "cargo",
};

const IDR = (amount: number): Money => ({ amount: Math.round(amount), currency: "IDR" });

function idr(m: Money | undefined, what: string): number | undefined {
	if (!m) return undefined;
	if (m.currency !== "IDR") throw new ProviderError(PROVIDER_ID, "invalid_request", `${what} must be in IDR, got ${m.currency}`);
	return Math.round(m.amount);
}

/** "2 - 3" days, "1" day, "1 - 3" hours. */
export function parseEta(range: unknown, unit: unknown): Rate["eta"] | undefined {
	const nums = String(range ?? "").match(/\d+/g)?.map(Number) ?? [];
	if (!nums.length) return undefined;
	const min = Math.min(...nums);
	const max = Math.max(...nums);
	const u = String(unit ?? "").toLowerCase();
	return { min, max, unit: u.startsWith("hour") ? "hours" : "days" };
}

const serviceType = (v: unknown): NonNullable<Rate["serviceType"]> => SERVICE_TYPES[String(v ?? "").toLowerCase()] ?? "other";

/** Phones as digits only: "+62 812-3456-7890" becomes "6281234567890", the form FaRaQueen books with. */
export const courierPhone = (phone: string | undefined): string => String(phone ?? "").replace(/\D/g, "");

const areaId = (a: Pick<Address, "carrierAreaIds">): string | undefined => a.carrierAreaIds?.[PROVIDER_ID]?.trim() || undefined;

const postal = (v: string | undefined): number | undefined => {
	const digits = String(v ?? "").replace(/\D/g, "");
	return digits ? Number(digits) : undefined;
};

interface ResolvedPlace {
	areaId?: string;
	postalCode?: number;
	coordinates?: { lat: number; lng: number };
}

/** Origin from the query, with the plugin settings as the fallback for anything core left out. */
function resolveOrigin(s: BiteshipSettings, origin: Address | undefined): ResolvedPlace & { name: string; phone: string; address: string; note: string } {
	const place: ResolvedPlace = {};
	const id = (origin && areaId(origin)) || s.origin.areaId || undefined;
	if (id) place.areaId = id;
	const pc = postal(origin?.postalCode) ?? postal(s.origin.postalCode);
	if (pc) place.postalCode = pc;
	const coordinates = origin?.coordinates ?? s.origin.coordinates;
	if (coordinates) place.coordinates = coordinates;
	return {
		...place,
		name: origin?.name || s.origin.name,
		phone: origin?.phone || s.origin.phone,
		address: [origin?.line1, origin?.line2].filter(Boolean).join(", ") || s.origin.address,
		note: origin?.note || s.origin.note,
	};
}

function resolveDestination(d: Address): ResolvedPlace {
	const place: ResolvedPlace = {};
	const id = areaId(d);
	if (id) place.areaId = id;
	const pc = postal(d.postalCode);
	if (pc) place.postalCode = pc;
	if (d.coordinates) place.coordinates = d.coordinates;
	return place;
}

/** Area id wins; the postal code is only sent without one (FaRaQueen). */
function placeFields(prefix: "origin" | "destination", p: ResolvedPlace, coordinateStyle: "flat" | "object"): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (p.areaId) out[`${prefix}_area_id`] = p.areaId;
	else if (p.postalCode) out[`${prefix}_postal_code`] = p.postalCode;
	if (p.coordinates) {
		if (coordinateStyle === "flat") {
			out[`${prefix}_latitude`] = p.coordinates.lat;
			out[`${prefix}_longitude`] = p.coordinates.lng;
		} else {
			out[`${prefix}_coordinate`] = { latitude: p.coordinates.lat, longitude: p.coordinates.lng };
		}
	}
	return out;
}

const located = (p: ResolvedPlace) => !!(p.areaId || p.postalCode || p.coordinates);

/** Street text for the courier: the street lines, plus the locality parts when no area id carries them. */
export function destinationAddress(d: Address): string {
	const parts = [d.line1, d.line2];
	if (!areaId(d)) parts.push(d.subdistrict, d.district, d.locality, d.region, d.postalCode);
	return cleanCourierText(parts.filter(Boolean).join(", "));
}

const mm2cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));

/** Items as Biteship wants them: clean names (FaRaQueen: name plus variant, 60 characters), IDR values, grams, cm. */
export function biteshipItems(items: ParcelItem[], category: string): Record<string, unknown>[] {
	if (!items.length) throw new ProviderError(PROVIDER_ID, "invalid_request", "a parcel needs at least one item");
	return items.map((i) => ({
		name: cleanCut(`${i.name} ${i.variantLabel ?? ""}`, 60) || "Item",
		...(i.variantLabel ? { description: cleanCut(i.variantLabel, 100) } : {}),
		...(i.sku ? { sku: cleanCut(i.sku, 60) } : {}),
		category,
		value: idr(i.unitValue, "item value") ?? 0,
		quantity: Math.max(1, Math.round(i.quantity)),
		weight: Math.max(1, Math.round(i.weightGrams)),
		...(i.dimensionsMm
			? { length: mm2cm(i.dimensionsMm.length), width: mm2cm(i.dimensionsMm.width), height: mm2cm(i.dimensionsMm.height) }
			: {}),
	}));
}

/** Date and time of an ISO instant in the store's time zone, as Biteship's delivery_date and delivery_time want them. */
export function localDateTime(isoInstant: string, timeZone: string): { date: string; time: string } {
	const t = new Date(isoInstant);
	if (Number.isNaN(t.getTime())) throw new ProviderError(PROVIDER_ID, "invalid_request", "pickup time is not a valid ISO date");
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
			.formatToParts(t)
			.map((p) => [p.type, p.value]),
	);
	return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function statusOf(raw: unknown, fallback: ShipmentStatus): ShipmentStatus {
	return toShipmentStatus(raw) ?? fallback;
}

function toIso(v: unknown): string | undefined {
	if (typeof v !== "string" || !v.trim()) return undefined;
	const t = Date.parse(v);
	return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

export function bookingFromOrder(json: Json): Booking {
	const providerStatus = String(json?.status ?? "confirmed").toLowerCase();
	const price = Number(json?.price);
	return {
		providerShipmentId: String(json?.id ?? ""),
		status: statusOf(providerStatus, "confirmed"),
		providerStatus,
		...(json?.courier?.waybill_id ? { waybill: String(json.courier.waybill_id) } : {}),
		...(json?.courier?.link ? { trackingUrl: String(json.courier.link) } : {}),
		...(Number.isFinite(price) && price > 0 ? { price: IDR(price) } : {}),
		raw: json,
	};
}

/**
 * Tracking from GET /v1/orders/:id. History entries Biteship labels with a status this adapter does not know keep the
 * last known status, so core never sees an invented phase.
 */
export function trackingFromOrder(json: Json): Tracking {
	const history: Json[] = Array.isArray(json?.courier?.history) ? json.courier.history : [];
	let last: ShipmentStatus = "confirmed";
	const events: TrackingEvent[] = history.map((h) => {
		const providerStatus = String(h?.status ?? "").toLowerCase();
		last = statusOf(providerStatus, last);
		const location = typeof h?.location === "string" && h.location.trim() ? h.location.trim() : undefined;
		return {
			status: last,
			providerStatus,
			note: String(h?.note ?? ""),
			at: toIso(h?.updated_at) ?? "",
			...(location ? { location } : {}),
		};
	});
	const providerStatus = String(json?.status ?? history.at(-1)?.status ?? "confirmed").toLowerCase();
	return {
		status: statusOf(providerStatus, last),
		providerStatus,
		...(json?.courier?.waybill_id ? { waybill: String(json.courier.waybill_id) } : {}),
		events,
	};
}

export function rateFromPricing(p: Json): Rate {
	const eta = parseEta(p?.shipment_duration_range ?? p?.duration, p?.shipment_duration_unit ?? p?.duration);
	return {
		courierCode: String(p?.courier_code ?? p?.company ?? "").toLowerCase(),
		serviceCode: String(p?.courier_service_code ?? p?.type ?? "").toLowerCase(),
		courierName: String(p?.courier_name ?? ""),
		serviceName: String(p?.courier_service_name ?? ""),
		price: IDR(Number(p?.price) || 0),
		...(eta ? { eta } : {}),
		serviceType: serviceType(p?.service_type),
	};
}

export function createBiteshipProvider(options: BiteshipOptions = {}): BiteshipProvider {
	const webhookHeader = (options.webhookHeader ?? DEFAULT_WEBHOOK_HEADER).trim().toLowerCase();
	const baseUrl = options.baseUrl;
	const call = <T = Json>(rt: ProviderRuntime, path: string, opts: { method?: "GET" | "POST" | "DELETE"; body?: unknown } = {}) =>
		request<T>(rt, path, { ...opts, ...(baseUrl ? { baseUrl } : {}) });
	const orderPath = (id: string) => {
		if (!id?.trim()) throw new ProviderError(PROVIDER_ID, "invalid_request", "missing Biteship order id");
		return `/orders/${encodeURIComponent(id.trim())}`;
	};

	const capabilities: ShippingCapabilities = {
		areaSearch: true,
		liveRates: true,
		// Biteship refuses a second live order with the same reference_id (HTTP 400, mapped to conflict with vendorCode
		// reference_id_used); a cancelled order frees it. Measured in sandbox on 2 Dec 2026. Core's claim row stays the
		// first guard.
		nativeIdempotency: true,
		cancel: true,
		carrierLabelPdf: options.carrierLabelPdf === true,
		cashOnDelivery: true,
		insurance: true,
		pickup: true,
		dropoff: true,
		returns: false,
		international: false,
	};

	/**
	 * Biteship's label PDF (GET /v1/orders/:id/shipping_labels, Grow plan or higher): 10 x 15 cm, no shipping fee
	 * or insurance amount, recipient name not censored (the courier needs it). Without the plan Biteship answers
	 * 422 (code 42200002, plan_required); while the PDF is still being made, 503 (retryable).
	 */
	const carrierLabelPdf: NonNullable<ShippingProvider["carrierLabelPdf"]> = async (rt, providerShipmentId, size) => {
		// Biteship offers a4, 8x10cm and 10x15cm. Every thermal size the contract names fits 10x15cm best.
		void size;
		const q = new URLSearchParams({ paper_size: "10x15cm", shipping_fee_shown: "false", insurance_fee_shown: "false", censor_receiver_name: "false" });
		const json = await call(rt, `${orderPath(providerShipmentId)}/shipping_labels?${q}`);
		const url = json?.shipping_label?.file_url;
		if (!url) throw new ProviderError(PROVIDER_ID, "upstream_unavailable", "label response without file_url", { retryable: true });
		return { url: String(url) };
	};

	const provider: BiteshipProvider = {
		kind: "shipping",
		id: PROVIDER_ID,
		label: "Biteship",
		contract: BITESHIP_CONTRACT_RANGE,
		countries: ["ID"],
		capabilities,
		webhookHeaders: [webhookHeader, DELIVERY_ID_HEADER],
		credentialFields: [
			{ name: "apiKey", secret: true, env: CREDENTIAL_ENV.apiKey, label: { key: "biteship.credentials.apiKey" }, help: { key: "biteship.credentials.apiKey.help" } },
			{
				name: "webhookSecret",
				secret: true,
				env: CREDENTIAL_ENV.webhookSecret,
				label: { key: "biteship.credentials.webhookSecret" },
				help: { key: "biteship.credentials.webhookSecret.help", params: { header: webhookHeader } },
			},
		],

		async checkConnection(rt): Promise<ConnectionCheck> {
			let key: string;
			try {
				key = apiKey(rt);
			} catch (err) {
				const mismatch = err instanceof ProviderError && err.options.vendorCode === "mode_mismatch";
				return { ok: false, message: { key: mismatch ? "biteship.connection.mode_mismatch" : "biteship.connection.missing_key" } };
			}
			const mode = keyMode(key);
			try {
				const json = await call(rt, "/couriers");
				const couriers = new Set((json?.couriers ?? []).map((c: Json) => c?.courier_code)).size;
				return { ok: true, ...(mode ? { mode } : {}), message: { key: "biteship.connection.ok", params: { couriers } } };
			} catch (err) {
				const code = err instanceof ProviderError ? err.code : "unknown";
				return { ok: false, ...(mode ? { mode } : {}), message: { key: code === "unauthorized" ? "biteship.connection.unauthorized" : "biteship.connection.failed", params: { code } } };
			}
		},

		async listCouriers(rt) {
			const json = await call(rt, "/couriers");
			return (json?.couriers ?? []).map((c: Json): CourierService => {
				const eta = parseEta(c?.shipment_duration_range, c?.shipment_duration_unit);
				return {
					courierCode: String(c?.courier_code ?? "").toLowerCase(),
					courierName: String(c?.courier_name ?? ""),
					serviceCode: String(c?.courier_service_code ?? "").toLowerCase(),
					serviceName: String(c?.courier_service_name ?? ""),
					...(c?.description ? { description: String(c.description) } : {}),
					serviceType: serviceType(c?.service_type),
					cashOnDelivery: c?.available_for_cash_on_delivery === true,
					...(eta ? { eta } : {}),
				};
			});
		},

		async searchAreas(rt, query, country) {
			const input = String(query ?? "").trim();
			if ((country || "ID").toUpperCase() !== "ID" || input.length < 3) return [];
			const json = await call(rt, `/maps/areas?countries=ID&type=single&input=${encodeURIComponent(input)}`);
			return (json?.areas ?? []).map((a: Json): Area => ({
				id: String(a.id),
				label: String(a.name ?? ""),
				...(a.postal_code ? { postalCode: String(a.postal_code) } : {}),
				country: "ID",
			}));
		},

		async quoteRates(rt, query: RateQuery) {
			if ((query.destination.country || "ID").toUpperCase() !== "ID") return [];
			const s = readSettings(rt);
			const origin = resolveOrigin(s, query.origin);
			const destination = resolveDestination(query.destination);
			if (!located(origin)) throw new ProviderError(PROVIDER_ID, "not_configured", "origin has no Biteship area id, postal code or coordinates");
			if (!located(destination)) throw new ProviderError(PROVIDER_ID, "invalid_request", "destination has no Biteship area id, postal code or coordinates");
			const couriers = (query.couriers?.length ? query.couriers : s.couriers).map((c) => c.trim().toLowerCase()).filter(Boolean);
			if (!couriers.length) return [];
			const cod = idr(query.cashOnDelivery?.amount, "cash on delivery amount");
			const insured = idr(query.insuredValue, "insured value");
			const json = await call(rt, "/rates/couriers", {
				method: "POST",
				body: {
					...placeFields("origin", origin, "flat"),
					...placeFields("destination", destination, "flat"),
					couriers: couriers.join(","),
					items: biteshipItems(query.items, s.itemCategory),
					...(insured ? { courier_insurance: insured } : {}),
					...(cod ? { destination_cash_on_delivery: cod, destination_cash_on_delivery_type: s.codSettlement } : {}),
				},
			});
			const allowed = new Set(couriers);
			const services = new Set(s.services);
			return ((json?.pricing ?? []) as Json[])
				.filter((p) => !cod || p?.available_for_cash_on_delivery === true)
				.map(rateFromPricing)
				.filter((r) => allowed.has(r.courierCode) && (!services.size || services.has(`${r.courierCode}:${r.serviceCode}`)))
				.sort((a, b) => a.price.amount - b.price.amount);
		},

		async book(rt, input: BookInput) {
			if (!input.idempotencyKey?.trim()) throw new ProviderError(PROVIDER_ID, "invalid_request", "idempotencyKey is required");
			const s = readSettings(rt);
			const origin = resolveOrigin(s, input.origin);
			const destination = resolveDestination(input.destination);
			if (!located(origin)) throw new ProviderError(PROVIDER_ID, "not_configured", "origin has no Biteship area id, postal code or coordinates");
			if (!located(destination)) throw new ProviderError(PROVIDER_ID, "invalid_request", "destination has no Biteship area id, postal code or coordinates");
			const cod = idr(input.cashOnDelivery?.amount, "cash on delivery amount");
			const insured = idr(input.insuredValue, "insured value");
			const pickup = input.pickup ?? { kind: "now" };
			const schedule = pickup.kind === "scheduled" ? localDateTime(pickup.from, rt.locale?.timeZone || "Asia/Jakarta") : undefined;
			const originName = cleanCut(origin.name, 100) || "Store";
			const originPhone = courierPhone(origin.phone);
			const destinationPhone = courierPhone(input.destination.phone);
			if (!originPhone) throw new ProviderError(PROVIDER_ID, "not_configured", "origin phone is not set");
			if (!destinationPhone) throw new ProviderError(PROVIDER_ID, "invalid_request", "destination phone is missing");
			const body = {
				// Core's claim key. Biteship refuses it while another live order holds it, and accepts it again after a cancel.
				reference_id: input.idempotencyKey.trim(),
				shipper_contact_name: originName,
				shipper_contact_phone: originPhone,
				origin_contact_name: originName,
				origin_contact_phone: originPhone,
				origin_address: cleanCut(origin.address, 500) || originName,
				...(cleanCourierText(origin.note) ? { origin_note: cleanCut(origin.note, 200) } : {}),
				...placeFields("origin", origin, "object"),
				...(pickup.kind === "dropoff" ? { origin_collection_method: "drop_off" } : {}),
				destination_contact_name: cleanCut(input.destination.name, 100) || "Pembeli",
				destination_contact_phone: destinationPhone,
				...(input.destination.email ? { destination_contact_email: input.destination.email.trim() } : {}),
				destination_address: destinationAddress(input.destination).slice(0, 500),
				...(cleanCourierText(input.destination.note) ? { destination_note: cleanCut(input.destination.note, 200) } : {}),
				...placeFields("destination", destination, "object"),
				...(cod ? { destination_cash_on_delivery: cod, destination_cash_on_delivery_type: s.codSettlement } : {}),
				courier_company: input.courierCode.trim().toLowerCase(),
				courier_type: input.serviceCode.trim().toLowerCase(),
				...(insured ? { courier_insurance: insured } : {}),
				delivery_type: schedule ? "scheduled" : "now",
				...(schedule ? { delivery_date: schedule.date, delivery_time: schedule.time } : {}),
				order_note: cleanCut(`${input.orderCode}${input.kind === "outbound" ? "" : ` ${input.kind}`}`, 100),
				metadata: { niaga_order_code: input.orderCode, niaga_idempotency_key: input.idempotencyKey.trim(), niaga_kind: input.kind },
				items: biteshipItems(input.items, s.itemCategory),
			};
			const json = await call(rt, "/orders", { method: "POST", body });
			const booking = bookingFromOrder(json);
			if (!booking.providerShipmentId) throw new ProviderError(PROVIDER_ID, "unknown", "Biteship created an order without an id", { details: { referenceId: body.reference_id } });
			return booking;
		},

		async cancel(rt, providerShipmentId, reason) {
			const r = String(reason ?? "").trim();
			const code = CANCEL_CODES.has(r) ? r : "others";
			const json = await call(rt, `${orderPath(providerShipmentId)}/cancel`, {
				method: "POST",
				body: { cancellation_reason_code: code, ...(code === "others" ? { cancellation_reason: cleanCut(r, 200) || "Cancelled by the store" } : {}) },
			});
			return { status: statusOf(json?.status, "cancelled") };
		},

		async track(rt, providerShipmentId) {
			return trackingFromOrder(await call(rt, orderPath(providerShipmentId)));
		},

		async labelData(rt, providerShipmentId) {
			return labelDataFromOrder(await call(rt, orderPath(providerShipmentId)));
		},

		async verifyWebhook(rt, webhook) {
			return verifyBiteshipWebhook(rt, webhook, webhookHeader);
		},

		parseWebhook(_rt, webhook) {
			return parseBiteshipWebhook(webhook);
		},
	};
	// Only declared when the plan allows it, so core never offers a button that ends in 422.
	if (capabilities.carrierLabelPdf) provider.carrierLabelPdf = carrierLabelPdf;
	return provider;
}
