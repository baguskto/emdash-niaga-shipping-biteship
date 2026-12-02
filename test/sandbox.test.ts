/**
 * Live tests against Biteship with a TEST key (biteship_test.*): area search, rates on a few routes, then one booking
 * that is cancelled right away. Skipped without BITESHIP_TEST_KEY, so CI stays offline. Refuses a live key.
 *
 *   BITESHIP_TEST_KEY=biteship_test.... pnpm test:sandbox
 *
 * BITESHIP_SANDBOX_PROBE=1 also books a second order with the same reference_id, to see whether Biteship refuses
 * duplicates (it decides `nativeIdempotency`); both orders are cancelled. BITESHIP_SANDBOX_REPORT=<file> writes the
 * results as JSON (never the key).
 */
import { ProviderError, type Address, type Booking, type ProviderRuntime, type Rate } from "emdash-niaga-commerce-contracts";
import { writeFileSync } from "node:fs";

import { afterAll, describe, expect, it } from "vitest";

import { createBiteshipProvider } from "../src/provider.js";
import { items, LOCALE } from "./helpers.js";

const KEY = process.env.BITESHIP_TEST_KEY?.trim() ?? "";
const PROBE = process.env.BITESHIP_SANDBOX_PROBE === "1";
if (KEY && !KEY.startsWith("biteship_test.")) throw new Error("BITESHIP_TEST_KEY must be a biteship_test key; live keys are refused");

const rt: ProviderRuntime = {
	fetch: (input, init) => fetch(input, init),
	log: { info: () => {}, warn: () => {}, error: () => {} },
	credentials: { apiKey: KEY },
	settings: { mode: "test", couriers: "jne,sicepat,jnt,anteraja,idexpress" },
	locale: LOCALE,
	now: () => new Date(),
};
const provider = createBiteshipProvider({ carrierLabelPdf: true });
const results: Record<string, unknown> = {};
const toCancel = new Set<string>();

const origin: Address = {
	name: "Niaga Sandbox",
	phone: "+6281200000000",
	line1: "Vanya Park, Jl. Boulevard Barat BSD City",
	locality: "Tangerang",
	postalCode: "15335",
	country: "ID",
};

async function area(query: string): Promise<{ id: string; postalCode?: string }> {
	const found = await provider.searchAreas!(rt, query, "ID");
	expect(found.length, `areas for ${query}`).toBeGreaterThan(0);
	return found[0]!;
}

const summary = (rates: Rate[]) => rates.slice(0, 6).map((r) => `${r.courierCode}:${r.serviceCode} ${r.price.amount}`);

describe.skipIf(!KEY)("Biteship sandbox (test key)", () => {
	let originAreaId = "";
	let bandung: Address;

	afterAll(async () => {
		for (const id of toCancel) await provider.cancel!(rt, id, "others").catch(() => undefined);
		const report = process.env.BITESHIP_SANDBOX_REPORT;
		if (report) writeFileSync(report, `${JSON.stringify(results, null, 2)}\n`);
	});

	it("checks the connection in sandbox mode", async () => {
		const check = await provider.checkConnection(rt);
		results.connection = check;
		expect(check).toMatchObject({ ok: true, mode: "sandbox" });
	});

	it("lists couriers", async () => {
		const list = await provider.listCouriers(rt);
		results.couriers = { services: list.length, couriers: [...new Set(list.map((c) => c.courierCode))].length };
		expect(list.length).toBeGreaterThan(0);
	});

	it("resolves areas", async () => {
		const o = await area("Pagedangan Tangerang 15335");
		originAreaId = o.id;
		const b = await area("Coblong Bandung");
		bandung = {
			name: "Siti <b>Sandbox</b> 🌸",
			phone: "+6281234567890",
			line1: "Jl. Dago No. 14 <br> RT 01/RW 02 😊",
			locality: "Bandung",
			postalCode: b.postalCode ?? "40132",
			country: "ID",
			carrierAreaIds: { biteship: b.id },
			note: "<i>pagar hijau</i> 🏠",
		};
		results.areas = { origin: o.id, bandung: b.id };
	});

	it("quotes rates on four routes (area ids and a postal-code-only route)", async () => {
		const from = { ...origin, carrierAreaIds: { biteship: originAreaId } };
		const routes: Record<string, Address> = {
			"BSD to Bandung (area)": bandung,
			"BSD to Surabaya (area)": { ...bandung, carrierAreaIds: { biteship: (await area("Gubeng Surabaya")).id } },
			"BSD to Denpasar (area)": { ...bandung, carrierAreaIds: { biteship: (await area("Denpasar Barat")).id } },
			"BSD to Jakarta Selatan (postal 12110)": { ...bandung, carrierAreaIds: {}, postalCode: "12110" },
		};
		const out: Record<string, string[]> = {};
		for (const [name, destination] of Object.entries(routes)) {
			const rates = await provider.quoteRates(rt, { origin: from, destination, items, couriers: [] });
			out[name] = summary(rates);
			expect(rates.length, name).toBeGreaterThan(0);
			for (const r of rates) expect(Number.isInteger(r.price.amount)).toBe(true);
		}
		results.rates = out;
	});

	it("books one order with dirty buyer text, reads it back, and cancels it", async () => {
		const from = { ...origin, carrierAreaIds: { biteship: originAreaId } };
		const rates = await provider.quoteRates(rt, { origin: from, destination: bandung, items, couriers: ["jne", "sicepat", "jnt", "anteraja"] });
		const rate = rates.find((r) => r.courierCode === "jne" && r.serviceCode === "reg") ?? rates.find((r) => r.serviceType === "standard") ?? rates[0]!;
		const key = `NIAGA-SBX-${Date.now()}`;
		const input = { idempotencyKey: key, orderCode: key, courierCode: rate.courierCode, serviceCode: rate.serviceCode, origin: from, destination: bandung, items, kind: "outbound" as const };
		const booking: Booking = await provider.book(rt, input);
		toCancel.add(booking.providerShipmentId);
		const raw = booking.raw as { reference_id?: string; destination?: { contact_name?: string; address?: string } };
		results.booking = {
			service: `${rate.courierCode}:${rate.serviceCode}`,
			id: booking.providerShipmentId,
			status: `${booking.providerStatus} -> ${booking.status}`,
			waybill: booking.waybill ?? null,
			price: booking.price?.amount ?? null,
			referenceId: raw.reference_id,
			sentName: raw.destination?.contact_name,
			sentAddress: raw.destination?.address,
		};
		expect(booking.providerShipmentId).toBeTruthy();
		expect(raw.reference_id).toBe(key);

		const tracking = await provider.track(rt, booking.providerShipmentId);
		results.tracking = { status: tracking.status, providerStatus: tracking.providerStatus, events: tracking.events.length };

		results.labelData = await provider.labelData(rt, booking.providerShipmentId).then(
			(l) => ({ waybill: l.waybill, courier: `${l.courierName} ${l.serviceName}`, routingCode: l.routingCode ?? null, weightGrams: l.weightGrams, items: l.items.length }),
			(e) => (e instanceof ProviderError ? `${e.code}: ${e.message}` : String(e)),
		);
		results.carrierLabelPdf = await provider.carrierLabelPdf!(rt, booking.providerShipmentId, "100x150mm").then(
			(r) => ({ url: r.url.replace(/\?.*$/, "?...") }),
			(e) => (e instanceof ProviderError ? `${e.code} (HTTP ${e.options.status ?? "-"}, vendor ${e.options.vendorCode ?? "-"})` : String(e)),
		);

		if (PROBE) {
			results.duplicateReference = await provider.book(rt, input).then(
				(b) => {
					toCancel.add(b.providerShipmentId);
					return `accepted: second order ${b.providerShipmentId} (${b.providerShipmentId === booking.providerShipmentId ? "same id" : "new id"})`;
				},
				(e) => (e instanceof ProviderError ? `refused: ${e.code} (HTTP ${e.options.status ?? "-"}) ${e.message}` : String(e)),
			);
		}

		const cancel = await provider.cancel!(rt, booking.providerShipmentId, "Niaga sandbox test, cancel right away");
		toCancel.delete(booking.providerShipmentId);
		results.cancel = cancel;
		expect(cancel.status).toBe("cancelled");
		const after = await provider.track(rt, booking.providerShipmentId);
		results.afterCancel = after.providerStatus;
		expect(after.status).toBe("cancelled");

		if (PROBE) {
			// Does a cancelled order free its reference_id? Decides whether core needs a new claim key to rebook.
			results.referenceAfterCancel = await provider.book(rt, input).then(
				(b) => {
					toCancel.add(b.providerShipmentId);
					return `accepted: new order ${b.providerShipmentId}`;
				},
				(e) => (e instanceof ProviderError ? `refused: ${e.code} (HTTP ${e.options.status ?? "-"}, vendor ${e.options.vendorCode ?? "-"}) ${e.message}` : String(e)),
			);
		}
	});
});
