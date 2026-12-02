/**
 * The status table ported from FaRaQueen lib/fulfillment.ts (STATUS_MAP) and the monotonic rule its shipping webhook
 * tests pin down ("never moves an order backwards on a late, out-of-order delivery").
 */
import { describe, expect, it } from "vitest";

import { messages } from "../src/messages.js";
import { BITESHIP_STATUS, movesForward, statusMessage, toShipmentStatus } from "../src/status.js";

describe("Biteship status mapping", () => {
	it("maps every documented Biteship status onto the contract", () => {
		expect(Object.fromEntries(Object.entries(BITESHIP_STATUS).map(([k, v]) => [k, v.status]))).toEqual({
			confirmed: "confirmed",
			scheduled: "confirmed",
			allocated: "allocated",
			picking_up: "picking_up",
			picked: "picked_up",
			in_transit: "in_transit",
			dropping_off: "out_for_delivery",
			delivered: "delivered",
			on_hold: "on_hold",
			rejected: "rejected",
			courier_not_found: "failed",
			return_in_transit: "returning",
			returned: "returned",
			cancelled: "cancelled",
			disposed: "failed",
		});
	});

	it("keeps FaRaQueen's ranks and problem flags", () => {
		const rank = (s: string) => BITESHIP_STATUS[s]!.rank;
		expect([rank("confirmed"), rank("allocated"), rank("picking_up"), rank("picked"), rank("dropping_off"), rank("delivered")]).toEqual([1, 2, 3, 4, 5, 9]);
		expect(Object.entries(BITESHIP_STATUS).filter(([, v]) => v.problem).map(([k]) => k).sort()).toEqual(
			["cancelled", "courier_not_found", "disposed", "on_hold", "rejected", "return_in_transit", "returned"].sort(),
		);
	});

	it("is case and space tolerant and returns null for unknown statuses", () => {
		expect(toShipmentStatus(" PICKED ")).toBe("picked_up");
		expect(toShipmentStatus("sorting_center")).toBeNull();
		expect(toShipmentStatus(undefined)).toBeNull();
	});

	it("never moves backwards: a late picked after delivered is history only, problems always apply", () => {
		expect(movesForward("confirmed", "picked")).toBe(true);
		expect(movesForward("picked", "dropping_off")).toBe(true);
		expect(movesForward("delivered", "picked")).toBe(false);
		expect(movesForward("delivered", "delivered")).toBe(true);
		expect(movesForward("picked", "return_in_transit")).toBe(true);
		expect(movesForward("returned", "on_hold")).toBe(true);
		expect(movesForward("picked", "sorting_center")).toBe(false);
		expect(movesForward(undefined, "confirmed")).toBe(true);
	});

	it("has a translated label for every status in both catalogues", () => {
		for (const s of Object.keys(BITESHIP_STATUS)) {
			const key = statusMessage(s).key as keyof typeof messages.en;
			expect(messages.en[key], s).toBeTruthy();
			expect(messages.id[key], s).toBeTruthy();
		}
		expect(statusMessage("sorting_center")).toEqual({ key: "biteship.status.unknown", params: { status: "sorting_center" } });
		expect(messages.id["biteship.status.picked"]).toBe("Paket diambil kurir");
		expect(Object.keys(messages.id).sort()).toEqual(Object.keys(messages.en).sort());
	});
});
