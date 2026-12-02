/**
 * The adapter against recorded Biteship responses. The first two blocks are ported from FaRaQueen test/providers.test.ts
 * (global fetch rule, label PDF); the booking block ports the adapter half of fulfillment.ts and admin-ux.test.ts
 * (clean text on booking, reference id per claim).
 */
import { ProviderError, type BookInput } from "emdash-niaga-commerce-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createBiteshipProvider, localDateTime, parseEta } from "../src/provider.js";
import {
	areasResponse,
	cancelled,
	couriersResponse,
	labelResponse,
	orderCreated,
	orderRetrieved,
	planError,
	ratesResponse,
} from "./fixtures/biteship.js";
import { destination, items, origin, runtime, strictFetch, TEST_KEY } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const bookInput = (over: Partial<BookInput> = {}): BookInput => ({
	idempotencyKey: "FQ-2612-0001",
	orderCode: "FQ-2612-0001",
	courierCode: "jne",
	serviceCode: "reg",
	origin,
	destination,
	items,
	kind: "outbound",
	...over,
});

describe("the adapter calls the injected fetch the way Workers allows (FaRaQueen providers.test)", () => {
	it("area search works when core passes the global fetch through", async () => {
		const f = strictFetch({ body: { success: true, areas: [{ id: "IDNP9", name: "Coblong, Bandung, Jawa Barat. 40132", postal_code: 40132 }] } });
		vi.stubGlobal("fetch", f.fn);
		const rt = runtime({ fetch: globalThis.fetch });
		const areas = await createBiteshipProvider().searchAreas!(rt, "Coblong", "ID");
		expect(areas).toEqual([{ id: "IDNP9", label: "Coblong, Bandung, Jawa Barat. 40132", postalCode: "40132", country: "ID" }]);
		expect(f.calls[0]!.url).toBe("https://api.biteship.com/v1/maps/areas?countries=ID&type=single&input=Coblong");
		expect(f.calls[0]!.headers.Authorization).toBe(TEST_KEY);
	});

	it("skips the call for short queries and other countries", async () => {
		const f = strictFetch([]);
		const p = createBiteshipProvider();
		expect(await p.searchAreas!(runtime({ fetch: f.fn }), "Co", "ID")).toEqual([]);
		expect(await p.searchAreas!(runtime({ fetch: f.fn }), "Singapore", "SG")).toEqual([]);
		expect(f.calls).toHaveLength(0);
		const g = strictFetch({ body: areasResponse });
		expect((await p.searchAreas!(runtime({ fetch: g.fn }), "coblong bandung", "id"))[0]).toMatchObject({ id: "IDNP9IDNC22IDND300IDZ40132", postalCode: "40132" });
		expect(g.calls[0]!.url).toContain("input=coblong%20bandung");
	});
});

describe("Biteship label PDF (FaRaQueen providers.test)", () => {
	it("asks for a 10 x 15 cm label without fees and returns the file url", async () => {
		const f = strictFetch({ body: labelResponse });
		const label = await createBiteshipProvider({ carrierLabelPdf: true }).carrierLabelPdf!(runtime({ fetch: f.fn }), "ord_1", "100x150mm");
		expect(label).toEqual({ url: "https://files.biteship.example/lbl.pdf" });
		const url = new URL(f.calls[0]!.url);
		expect(url.pathname).toBe("/v1/orders/ord_1/shipping_labels");
		expect(Object.fromEntries(url.searchParams)).toEqual({ paper_size: "10x15cm", shipping_fee_shown: "false", insurance_fee_shown: "false", censor_receiver_name: "false" });
	});

	it("surfaces the plan error so the admin can say the plan lacks the feature", async () => {
		const f = strictFetch({ status: 422, body: planError });
		const err = await createBiteshipProvider({ carrierLabelPdf: true }).carrierLabelPdf!(runtime({ fetch: f.fn }), "ord_1", "A6").catch((e) => e);
		expect(err).toBeInstanceOf(ProviderError);
		expect(err).toMatchObject({ provider: "biteship", code: "plan_required", options: { status: 422, vendorCode: "42200002", retryable: false } });
	});

	it("a 503 while Biteship renders the PDF is retryable", async () => {
		const f = strictFetch({ status: 503, body: { success: false, error: "Label is being generated" } });
		const err = await createBiteshipProvider({ carrierLabelPdf: true }).carrierLabelPdf!(runtime({ fetch: f.fn }), "ord_1", "4x6in").catch((e) => e);
		expect(err).toMatchObject({ code: "upstream_unavailable", options: { retryable: true } });
	});

	it("is not offered at all without the capability flag (own labels are the default)", () => {
		const p = createBiteshipProvider();
		expect(p.capabilities.carrierLabelPdf).toBe(false);
		expect(p.carrierLabelPdf).toBeUndefined();
	});
});

describe("rates", () => {
	it("posts area ids, the enabled couriers and clean items, and returns sorted IDR rates", async () => {
		const f = strictFetch({ body: ratesResponse });
		const rates = await createBiteshipProvider().quoteRates(runtime({ fetch: f.fn }), { origin, destination, items, couriers: ["jne", "sicepat"] });
		const body = f.calls[0]!.body as Record<string, unknown>;
		expect(f.calls[0]).toMatchObject({ method: "POST", url: "https://api.biteship.com/v1/rates/couriers" });
		expect(body).toMatchObject({ origin_area_id: "IDNP3IDNC445IDND5611IDZ15335", destination_area_id: "IDNP9IDNC22IDND300IDZ40132", couriers: "jne,sicepat" });
		expect(body).not.toHaveProperty("origin_postal_code");
		expect(body.items).toEqual([
			{ name: "Bailey Cardi Rajut Hitam, Reguler", description: "Hitam, Reguler", sku: "BAILEY-HITAM-REG", category: "others", value: 189000, quantity: 1, weight: 350 },
			{ name: "Inner Ciput Rajut Hitam", description: "Hitam", sku: "CIPUT-HITAM", category: "others", value: 25000, quantity: 2, weight: 50 },
		]);
		// grab is not an enabled courier, so its rate is dropped even though Biteship returned it.
		expect(rates.map((r) => `${r.courierCode}:${r.serviceCode}:${r.price.amount}`)).toEqual(["sicepat:reg:16500", "jne:reg:18000", "jne:yes:31000"]);
		expect(rates[1]).toEqual({
			courierCode: "jne",
			serviceCode: "reg",
			courierName: "JNE",
			serviceName: "Reguler",
			price: { amount: 18000, currency: "IDR" },
			eta: { min: 2, max: 3, unit: "days" },
			serviceType: "standard",
		});
		expect(rates[2]).toMatchObject({ eta: { min: 1, max: 1, unit: "days" }, serviceType: "express" });
	});

	it("falls back to the settings: courier list, origin area, and postal codes without an area id", async () => {
		const f = strictFetch({ body: ratesResponse });
		const dest = { ...destination, carrierAreaIds: {} };
		await createBiteshipProvider().quoteRates(runtime({ fetch: f.fn }), { origin: { ...origin, carrierAreaIds: {} }, destination: dest, items, couriers: [] });
		expect(f.calls[0]!.body).toMatchObject({
			origin_area_id: "IDNP3IDNC445IDND5611IDZ15335",
			destination_postal_code: 40132,
			couriers: "jne,sicepat,jnt,anteraja,idexpress",
		});
	});

	it("applies the service filter setting and the COD flag", async () => {
		const f = strictFetch({ body: ratesResponse });
		const rt = runtime({ fetch: f.fn });
		const rates = await createBiteshipProvider().quoteRates({ ...rt, settings: { ...rt.settings, services: "jne:reg, jne:yes" } }, {
			origin,
			destination,
			items,
			couriers: ["jne", "sicepat"],
			cashOnDelivery: { amount: { amount: 239000, currency: "IDR" } },
		});
		expect(f.calls[0]!.body).toMatchObject({ destination_cash_on_delivery: 239000, destination_cash_on_delivery_type: "7_days" });
		expect(rates.map((r) => `${r.courierCode}:${r.serviceCode}`)).toEqual(["jne:reg"]);
	});

	it("sends coordinates for instant couriers and dimensions in centimetres", async () => {
		const f = strictFetch({ body: ratesResponse });
		await createBiteshipProvider().quoteRates(runtime({ fetch: f.fn }), {
			origin: { ...origin, coordinates: { lat: -6.3, lng: 106.65 } },
			destination: { ...destination, coordinates: { lat: -6.89, lng: 107.61 } },
			items: [{ ...items[0]!, dimensionsMm: { length: 305, width: 200, height: 41 } }],
			couriers: ["grab"],
		});
		expect(f.calls[0]!.body).toMatchObject({ origin_latitude: -6.3, origin_longitude: 106.65, destination_latitude: -6.89, destination_longitude: 107.61 });
		expect((f.calls[0]!.body as { items: unknown[] }).items[0]).toMatchObject({ length: 31, width: 20, height: 5 });
	});

	it("refuses non-IDR money, empty parcels and unlocatable addresses before calling Biteship", async () => {
		const f = strictFetch([]);
		const p = createBiteshipProvider();
		const rt = runtime({ fetch: f.fn });
		await expect(p.quoteRates(rt, { origin, destination, items: [{ ...items[0]!, unitValue: { amount: 1000, currency: "USD" } }], couriers: ["jne"] })).rejects.toMatchObject({ code: "invalid_request" });
		await expect(p.quoteRates(rt, { origin, destination, items: [], couriers: ["jne"] })).rejects.toMatchObject({ code: "invalid_request" });
		await expect(p.quoteRates(rt, { origin, destination: { ...destination, carrierAreaIds: {}, postalCode: "" }, items, couriers: ["jne"] })).rejects.toMatchObject({ code: "invalid_request" });
		await expect(p.quoteRates({ ...rt, settings: {} }, { origin: { ...origin, carrierAreaIds: {}, postalCode: "" }, destination, items, couriers: ["jne"] })).rejects.toMatchObject({ code: "not_configured" });
		expect(await p.quoteRates(rt, { origin, destination: { ...destination, country: "SG" }, items, couriers: ["jne"] })).toEqual([]);
		expect(f.calls).toHaveLength(0);
	});

	it("lists the live courier catalogue for the admin's courier filter", async () => {
		const f = strictFetch({ body: couriersResponse });
		const list = await createBiteshipProvider().listCouriers(runtime({ fetch: f.fn }));
		expect(f.calls[0]!.url).toBe("https://api.biteship.com/v1/couriers");
		expect(list.map((c) => `${c.courierCode}:${c.serviceCode}:${c.serviceType}:${c.cashOnDelivery}`)).toEqual(["jne:reg:standard:true", "jne:yes:express:false", "grab:instant:same_day:false"]);
		expect(list[2]!.eta).toEqual({ min: 1, max: 3, unit: "hours" });
	});
});

describe("booking (core claims first; the adapter forwards the claim key and clean text)", () => {
	it("sends the idempotency key as reference_id and maps the created order", async () => {
		const f = strictFetch({ body: orderCreated });
		const booking = await createBiteshipProvider().book(runtime({ fetch: f.fn }), bookInput());
		const body = f.calls[0]!.body as Record<string, unknown>;
		expect(f.calls[0]).toMatchObject({ method: "POST", url: "https://api.biteship.com/v1/orders" });
		expect(body).toMatchObject({
			reference_id: "FQ-2612-0001",
			shipper_contact_name: "FaRaQueen Store",
			origin_contact_name: "FaRaQueen Store",
			origin_contact_phone: "6280000000000",
			origin_area_id: "IDNP3IDNC445IDND5611IDZ15335",
			destination_contact_name: "Siti Aminah",
			destination_contact_phone: "6281234567890",
			destination_address: "Jl. Dago No. 14, RT 01/RW 02",
			destination_area_id: "IDNP9IDNC22IDND300IDZ40132",
			courier_company: "jne",
			courier_type: "reg",
			delivery_type: "now",
			metadata: { niaga_order_code: "FQ-2612-0001", niaga_idempotency_key: "FQ-2612-0001", niaga_kind: "outbound" },
		});
		expect(body).not.toHaveProperty("destination_cash_on_delivery");
		expect(booking).toEqual({
			providerShipmentId: "6745bf0e6b4f2c0012ab34cd",
			status: "confirmed",
			providerStatus: "confirmed",
			waybill: "JNE0012345678",
			trackingUrl: "https://track.biteship.com/6745bf0e6b4f2c0012ab34ce",
			price: { amount: 18000, currency: "IDR" },
			raw: orderCreated,
		});
	});

	it("a resend claim key goes through unchanged, so retries of one claim reuse one reference", async () => {
		const f = strictFetch([{ body: orderCreated }, { body: orderCreated }]);
		const p = createBiteshipProvider();
		await p.book(runtime({ fetch: f.fn }), bookInput({ idempotencyKey: "FQ-2612-0001-R1", kind: "resend" }));
		await p.book(runtime({ fetch: f.fn }), bookInput({ idempotencyKey: "FQ-2612-0001-R1", kind: "resend" }));
		expect(f.calls.map((c) => (c.body as { reference_id: string }).reference_id)).toEqual(["FQ-2612-0001-R1", "FQ-2612-0001-R1"]);
		expect(f.calls[0]!.body).toMatchObject({ order_note: "FQ-2612-0001 resend", metadata: { niaga_kind: "resend" } });
		await expect(p.book(runtime({ fetch: f.fn }), bookInput({ idempotencyKey: " " }))).rejects.toMatchObject({ code: "invalid_request" });
	});

	it("books the courier with clean text while core keeps what the buyer typed (FaRaQueen admin-ux M8)", async () => {
		const f = strictFetch({ body: orderCreated });
		const dirty = {
			...destination,
			name: "Rina 🌸 <b>VIP</b>",
			line1: "Jl. Melati No. 5 <br> RT 03/RW 07 😊",
			note: "<i>kado</i> 🎁",
		};
		await createBiteshipProvider().book(runtime({ fetch: f.fn }), bookInput({
			destination: dirty,
			items: [{ ...items[0]!, name: "Cardi <b>Rajut</b> ✨", variantLabel: "Hitam 🖤" }],
		}));
		const body = f.calls[0]!.body as Record<string, unknown>;
		expect(body).toMatchObject({ destination_contact_name: "Rina VIP", destination_address: "Jl. Melati No. 5 RT 03/RW 07", destination_note: "kado" });
		expect((body.items as { name: string }[])[0]!.name).toBe("Cardi Rajut Hitam");
		expect(JSON.stringify(body)).not.toMatch(/[<>]|\p{Extended_Pictographic}/u);
		expect(dirty.name).toBe("Rina 🌸 <b>VIP</b>");
	});

	it("cuts item names to 60 characters like FaRaQueen and adds locality text when no area id is known", async () => {
		const f = strictFetch({ body: orderCreated });
		await createBiteshipProvider().book(runtime({ fetch: f.fn }), bookInput({
			destination: { ...destination, carrierAreaIds: undefined, subdistrict: "Dago" },
			items: [{ ...items[0]!, name: "Gamis Premium Ceruty Babydoll Full Payet Exclusive Edition", variantLabel: "Maroon, XL" }],
		}));
		const body = f.calls[0]!.body as Record<string, unknown>;
		expect((body.items as { name: string }[])[0]!.name).toHaveLength(60);
		expect(body.destination_address).toBe("Jl. Dago No. 14, RT 01/RW 02, Dago, Coblong, Bandung, Jawa Barat, 40132");
		expect(body).toMatchObject({ destination_postal_code: 40132 });
	});

	it("maps COD, insurance, drop-off and a scheduled pickup in the store's time zone", async () => {
		const f = strictFetch([{ body: orderCreated }, { body: orderCreated }]);
		const p = createBiteshipProvider();
		const rt = runtime({ fetch: f.fn });
		await p.book(rt, bookInput({
			cashOnDelivery: { amount: { amount: 239000, currency: "IDR" } },
			insuredValue: { amount: 239000, currency: "IDR" },
			pickup: { kind: "scheduled", from: "2026-12-03T02:00:00.000Z", to: "2026-12-03T05:00:00.000Z" },
		}));
		expect(f.calls[0]!.body).toMatchObject({
			destination_cash_on_delivery: 239000,
			destination_cash_on_delivery_type: "7_days",
			courier_insurance: 239000,
			delivery_type: "scheduled",
			delivery_date: "2026-12-03",
			delivery_time: "09:00",
		});
		await p.book(rt, bookInput({ pickup: { kind: "dropoff" } }));
		expect(f.calls[1]!.body).toMatchObject({ origin_collection_method: "drop_off", delivery_type: "now" });
	});

	it("turns Biteship refusals into ProviderErrors without leaking the key", async () => {
		const cases: [number, unknown, string, boolean][] = [
			[400, { success: false, error: "Courier type not found" }, "invalid_request", false],
			[401, { success: false, error: "Unauthorized" }, "unauthorized", false],
			[406, { success: false, error: "Not Acceptable" }, "invalid_request", false],
			[429, { success: false, error: "Too many requests" }, "rate_limited", true],
			[500, null, "upstream_unavailable", true],
			[200, { success: false, error: "Something odd" }, "unknown", false],
		];
		for (const [status, body, code, retryable] of cases) {
			const f = strictFetch({ status, body });
			const rt = runtime({ fetch: f.fn });
			const err = await createBiteshipProvider().book(rt, bookInput()).catch((e) => e);
			expect(err, `${status}`).toBeInstanceOf(ProviderError);
			expect(err, `${status}`).toMatchObject({ code, options: { status, retryable } });
			expect(String(err.message) + JSON.stringify(rt.logs)).not.toContain(TEST_KEY);
		}
		const e406 = await createBiteshipProvider().book(runtime({ fetch: strictFetch({ status: 406, body: {} }).fn }), bookInput()).catch((e) => e);
		expect(e406.message).toMatch(/HTML or emoji/);
	});

	it("a second live order with the same claim key is a conflict, not an input error (sandbox finding)", async () => {
		const f = strictFetch({ status: 400, body: { success: false, error: "Reference id has already been used before. Please input other reference id", code: 40002060 } });
		const err = await createBiteshipProvider().book(runtime({ fetch: f.fn }), bookInput()).catch((e) => e);
		expect(err).toMatchObject({ code: "conflict", options: { status: 400, retryable: false, vendorCode: "reference_id_used" } });
		expect(createBiteshipProvider().capabilities.nativeIdempotency).toBe(true);
	});

	it("a network failure is retryable", async () => {
		const rt = runtime({ fetch: () => Promise.reject(new TypeError("fetch failed")) });
		await expect(createBiteshipProvider().book(rt, bookInput())).rejects.toMatchObject({ code: "upstream_unavailable", options: { retryable: true } });
	});
});

describe("cancel, tracking and label data", () => {
	it("cancels with a free-text reason as 'others' and a known code as is", async () => {
		const f = strictFetch([{ body: cancelled }, { body: cancelled }]);
		const p = createBiteshipProvider();
		expect(await p.cancel!(runtime({ fetch: f.fn }), "6745bf0e6b4f2c0012ab34cd", "Buyer changed the <b>address</b>")).toEqual({ status: "cancelled" });
		await p.cancel!(runtime({ fetch: f.fn }), "6745bf0e6b4f2c0012ab34cd", "change_courier");
		expect(f.calls[0]).toMatchObject({
			method: "POST",
			url: "https://api.biteship.com/v1/orders/6745bf0e6b4f2c0012ab34cd/cancel",
			body: { cancellation_reason_code: "others", cancellation_reason: "Buyer changed the address" },
		});
		expect(f.calls[1]!.body).toEqual({ cancellation_reason_code: "change_courier" });
	});

	it("tracks with normalised statuses, UTC times and unknown history steps kept at the last known status", async () => {
		const f = strictFetch({ body: orderRetrieved });
		const t = await createBiteshipProvider().track(runtime({ fetch: f.fn }), "6745bf0e6b4f2c0012ab34cd");
		expect(f.calls[0]!.url).toBe("https://api.biteship.com/v1/orders/6745bf0e6b4f2c0012ab34cd");
		expect(t).toMatchObject({ status: "out_for_delivery", providerStatus: "dropping_off", waybill: "JNE0012345678" });
		expect(t.events.map((e) => [e.providerStatus, e.status, e.at])).toEqual([
			["confirmed", "confirmed", "2026-12-02T03:00:00.000Z"],
			["allocated", "allocated", "2026-12-02T04:00:00.000Z"],
			["picked", "picked_up", "2026-12-02T08:00:00.000Z"],
			["sorting_center", "picked_up", "2026-12-02T19:00:00.000Z"],
			["dropping_off", "out_for_delivery", "2026-12-03T02:00:00.000Z"],
		]);
		expect(t.events[3]!.note).toBe("Paket di hub Bandung");
	});

	it("builds label data with the routing code, weights and items, and no prices", async () => {
		const f = strictFetch({ body: orderRetrieved });
		const label = await createBiteshipProvider().labelData(runtime({ fetch: f.fn }), "6745bf0e6b4f2c0012ab34cd");
		expect(label).toEqual({
			waybill: "JNE0012345678",
			barcode: { value: "JNE0012345678", symbology: "code128" },
			courierCode: "jne",
			courierName: "JNE",
			serviceName: "REG",
			serviceCode: "reg",
			routingCode: "CGK-BDO 01",
			insured: false,
			carrierMarks: ["Non-COD"],
			trackingUrl: "https://track.biteship.com/6745bf0e6b4f2c0012ab34ce",
			weightGrams: 450,
			items: [
				{ name: "Bailey Cardi Rajut Hitam, Reguler", description: "Hitam, Reguler", sku: "BAILEY-HITAM-REG", quantity: 1, weightGrams: 350 },
				{ name: "Inner Ciput Rajut Hitam", description: "Hitam", sku: "CIPUT-HITAM", quantity: 2, weightGrams: 50 },
			],
		});
		expect(JSON.stringify(label)).not.toMatch(/189000|18000|price/);
	});

	it("label data before the waybill exists is a retryable conflict", async () => {
		const f = strictFetch({ body: { ...orderCreated, courier: { ...orderCreated.courier, waybill_id: null } } });
		await expect(createBiteshipProvider().labelData(runtime({ fetch: f.fn }), "x")).rejects.toMatchObject({ code: "conflict", options: { retryable: true } });
	});

	it("refuses an empty shipment id and escapes ids in the path", async () => {
		const f = strictFetch({ body: orderRetrieved });
		await expect(createBiteshipProvider().track(runtime({ fetch: f.fn }), " ")).rejects.toMatchObject({ code: "invalid_request" });
		await createBiteshipProvider().track(runtime({ fetch: f.fn }), "a/b?c");
		expect(f.calls[0]!.url).toBe("https://api.biteship.com/v1/orders/a%2Fb%3Fc");
	});
});

describe("credentials, mode and connection check", () => {
	it("refuses to call without a key, and when the key contradicts the mode", async () => {
		const f = strictFetch([]);
		const p = createBiteshipProvider();
		const rt = runtime({ fetch: f.fn });
		await expect(p.track({ ...rt, credentials: {} }, "x")).rejects.toMatchObject({ code: "not_configured" });
		await expect(p.track({ ...rt, settings: { ...rt.settings, mode: "live" } }, "x")).rejects.toMatchObject({ code: "not_configured", options: { vendorCode: "mode_mismatch" } });
		await expect(p.track({ ...rt, credentials: { apiKey: "biteship_live.x" } }, "x")).rejects.toMatchObject({ code: "not_configured" });
		expect(f.calls).toHaveLength(0);
	});

	it("reports the connection with the key's mode and the courier count", async () => {
		const p = createBiteshipProvider();
		expect(await p.checkConnection(runtime({ fetch: strictFetch({ body: couriersResponse }).fn }))).toEqual({
			ok: true,
			mode: "sandbox",
			message: { key: "biteship.connection.ok", params: { couriers: 2 } },
		});
		expect(await p.checkConnection(runtime({ fetch: strictFetch({ status: 401, body: { success: false, error: "Unauthorized" } }).fn }))).toMatchObject({
			ok: false,
			message: { key: "biteship.connection.unauthorized" },
		});
		const rt = runtime({ fetch: strictFetch([]).fn });
		expect(await p.checkConnection({ ...rt, credentials: {} })).toMatchObject({ ok: false, message: { key: "biteship.connection.missing_key" } });
		expect(await p.checkConnection({ ...rt, settings: { mode: "live" } })).toMatchObject({ ok: false, message: { key: "biteship.connection.mode_mismatch" } });
	});
});

describe("helpers", () => {
	it("parses Biteship durations", () => {
		expect(parseEta("2 - 3", "days")).toEqual({ min: 2, max: 3, unit: "days" });
		expect(parseEta("1", "days")).toEqual({ min: 1, max: 1, unit: "days" });
		expect(parseEta("1 - 3", "hours")).toEqual({ min: 1, max: 3, unit: "hours" });
		expect(parseEta("", "days")).toBeUndefined();
	});

	it("turns an instant into the store's local date and time", () => {
		expect(localDateTime("2026-12-02T17:30:00.000Z", "Asia/Jakarta")).toEqual({ date: "2026-12-03", time: "00:30" });
		expect(localDateTime("2026-12-02T17:30:00.000Z", "Asia/Makassar")).toEqual({ date: "2026-12-03", time: "01:30" });
		expect(() => localDateTime("tomorrow", "Asia/Jakarta")).toThrow(ProviderError);
	});
});
