/**
 * LabelData from a Biteship order: what the print station needs from the carrier side to print the store's own label
 * (the default; Biteship's own PDF is optional and plan-gated). Ported from FaRaQueen lib/labels.ts. No prices: a
 * label never shows the shipping fee or item values.
 */
import { ProviderError, type LabelData, type Money } from "emdash-niaga-commerce-contracts";

import type { Json } from "./client.js";

/** Courier names as printed on the sticker. The courier checks this before taking the parcel. */
export const COURIER_NAMES: Readonly<Record<string, string>> = {
	jne: "JNE",
	jnt: "J&T",
	sicepat: "SiCepat",
	anteraja: "AnterAja",
	idexpress: "ID Express",
	sap: "SAP",
	ninja: "Ninja Xpress",
	lion: "Lion Parcel",
	pos: "POS Indonesia",
	tiki: "TIKI",
	rpx: "RPX",
	wahana: "Wahana",
	jet: "JET",
	sentralcargo: "Sentral Cargo",
	paxel: "Paxel",
	gojek: "GoSend",
	grab: "GrabExpress",
	lalamove: "Lalamove",
	borzo: "Borzo",
};

export const courierName = (code: string | null | undefined): string => {
	const c = String(code ?? "").trim().toLowerCase();
	return COURIER_NAMES[c] ?? (c ? c.toUpperCase() : "");
};

/** Biteship courier.routing_code (sorting hub code), only some couriers send one. Accepts the raw JSON or its text. */
export function extractRoutingCode(raw: unknown): string | undefined {
	let order: Json = raw;
	if (typeof raw === "string") {
		try {
			order = JSON.parse(raw);
		} catch {
			return undefined;
		}
	}
	const code = order?.courier?.routing_code;
	return typeof code === "string" && code.trim() ? code.trim().slice(0, 24) : undefined;
}

export interface LabelItem {
	name: string;
	description?: string;
	sku?: string;
	quantity: number;
	/** Unit weight in grams. */
	weightGrams: number;
}

/**
 * The contract's LabelData plus the parcel facts Biteship holds: total weight, items and the service code. Assignable
 * to LabelData, so core can forward it as is; the print station reads the extra fields when present.
 */
export interface BiteshipLabelData extends LabelData {
	serviceCode: string;
	/** Sum of unit weight times quantity, grams. */
	weightGrams: number;
	items: LabelItem[];
}

const int = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? Math.round(n) : 0;
};

/** Maps a Biteship order (create or retrieve response, or a stored raw copy) to label data. Needs a waybill. */
export function labelDataFromOrder(order: Json): BiteshipLabelData {
	const courier = order?.courier ?? {};
	const waybill = typeof courier.waybill_id === "string" ? courier.waybill_id.trim() : "";
	if (!waybill) {
		throw new ProviderError("biteship", "conflict", "the courier has not issued a waybill for this order yet", { retryable: true });
	}
	const code = String(courier.company ?? "").toLowerCase();
	const service = String(courier.type ?? "").toLowerCase();
	const items: LabelItem[] = (Array.isArray(order?.items) ? order.items : []).map((i: Json) => ({
		name: String(i?.name ?? ""),
		...(i?.description ? { description: String(i.description) } : {}),
		...(i?.sku ? { sku: String(i.sku) } : {}),
		quantity: Math.max(1, int(i?.quantity)),
		weightGrams: Math.max(0, int(i?.weight)),
	}));
	const codAmount = int(order?.destination?.cash_on_delivery?.amount);
	const cod: Money | undefined = codAmount > 0 ? { amount: codAmount, currency: String(order?.destination?.cash_on_delivery?.amount_currency ?? "IDR") } : undefined;
	const insured = int(courier?.insurance?.amount) > 0;
	const routingCode = extractRoutingCode(order);
	return {
		waybill,
		barcode: { value: waybill, symbology: "code128" },
		courierCode: code,
		courierName: courierName(code),
		serviceName: service.toUpperCase(),
		serviceCode: service,
		...(routingCode ? { routingCode } : {}),
		...(cod ? { cashOnDelivery: cod } : {}),
		insured,
		carrierMarks: cod ? ["COD"] : ["Non-COD"],
		...(typeof courier.link === "string" && courier.link ? { trackingUrl: courier.link } : {}),
		weightGrams: items.reduce((s, i) => s + i.weightGrams * i.quantity, 0),
		items,
	};
}
