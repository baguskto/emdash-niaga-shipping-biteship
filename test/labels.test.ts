/** Ported from FaRaQueen test/print-label.test.ts (routing code, courier names on the sticker). */
import { describe, expect, it } from "vitest";

import { courierName, extractRoutingCode, labelDataFromOrder } from "../src/labels.js";
import { orderCreated } from "./fixtures/biteship.js";

describe("label data from a Biteship order", () => {
	it("reads the Biteship routing code from the booking response, raw or stored as text", () => {
		expect(extractRoutingCode({ courier: { waybill_id: "X", routing_code: "CGK-BDO 01" } })).toBe("CGK-BDO 01");
		expect(extractRoutingCode(JSON.stringify({ courier: { routing_code: "  BDO-01  " } }))).toBe("BDO-01");
		expect(extractRoutingCode("{not json")).toBeUndefined();
		expect(extractRoutingCode({ courier: { routing_code: null } })).toBeUndefined();
		expect(extractRoutingCode({ courier: { routing_code: "X".repeat(40) } })).toHaveLength(24);
	});

	it("names couriers the way the sticker prints them", () => {
		expect(courierName("jne")).toBe("JNE");
		expect(courierName("jnt")).toBe("J&T");
		expect(courierName("sicepat")).toBe("SiCepat");
		expect(courierName("JNT")).toBe("J&T");
		expect(courierName("newco")).toBe("NEWCO");
		expect(courierName(undefined)).toBe("");
	});

	it("works from a stored booking response, marks COD and insurance, and has no prices", () => {
		const cod = {
			...orderCreated,
			destination: { ...orderCreated.destination, cash_on_delivery: { amount: 239000, amount_currency: "IDR", fee: 5000 } },
			courier: { ...orderCreated.courier, company: "sicepat", type: "reg", insurance: { amount: 239000, fee: 1200 }, routing_code: null },
		};
		const label = labelDataFromOrder(cod);
		expect(label).toMatchObject({
			waybill: "JNE0012345678",
			courierName: "SiCepat",
			cashOnDelivery: { amount: 239000, currency: "IDR" },
			insured: true,
			carrierMarks: ["COD"],
			weightGrams: 450,
		});
		expect(label).not.toHaveProperty("routingCode");
		expect(label.items.map((i) => [i.name, i.quantity, i.weightGrams])).toEqual([
			["Bailey Cardi Rajut Hitam, Reguler", 1, 350],
			["Inner Ciput Rajut Hitam", 2, 50],
		]);
	});
});
