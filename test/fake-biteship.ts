/**
 * An in-memory Biteship API for the conformance harness: areas, couriers, rates, orders (create, retrieve, cancel)
 * and shipping labels, with the raw-key Authorization check and the reference_id rule the sandbox showed (a live
 * order holds its reference; a cancelled one frees it). Responses reuse the recorded fixtures.
 */
import type { ProviderRuntime } from "emdash-niaga-commerce-contracts";

import { areasResponse, couriersResponse, labelResponse, orderCreated, ratesResponse } from "./fixtures/biteship.js";

type Order = typeof orderCreated & { status: string; courier: typeof orderCreated.courier & { history: { status: string; note: string; updated_at: string }[] } };

const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

export function fakeBiteship(apiKey: string): ProviderRuntime["fetch"] {
	const orders = new Map<string, Order>();
	let seq = 0;
	return function (this: unknown, input: string, init?: RequestInit) {
		if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
		if (auth !== apiKey) return json(401, { success: false, error: "Unauthorized", code: 40101001 });
		const path = url.pathname.replace(/^\/v1/, "");
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};

		if (method === "GET" && path === "/maps/areas") return json(200, areasResponse);
		if (method === "GET" && path === "/couriers") return json(200, couriersResponse);
		if (method === "POST" && path === "/rates/couriers") return json(200, ratesResponse);
		if (method === "POST" && path === "/orders") {
			const live = [...orders.values()].some((o) => o.reference_id === body.reference_id && o.status !== "cancelled");
			if (live) return json(400, { success: false, error: "Reference id has already been used before. Please input other reference id" });
			seq += 1;
			const id = `fake${String(seq).padStart(20, "0")}`;
			const order: Order = {
				...orderCreated,
				id,
				reference_id: body.reference_id,
				status: "confirmed",
				courier: {
					...orderCreated.courier,
					company: body.courier_company,
					type: body.courier_type,
					waybill_id: `WYB-${seq}`,
					history: [{ status: "confirmed", note: "Order has been confirmed.", updated_at: "2026-12-02T10:00:00+07:00" }],
				},
			};
			orders.set(id, order);
			return json(200, order);
		}
		const m = path.match(/^\/orders\/([^/]+)(\/cancel|\/shipping_labels)?$/);
		const order = m ? orders.get(decodeURIComponent(m[1]!)) : undefined;
		if (m && !order) return json(404, { success: false, error: "Order not found", code: 40400001 });
		if (order && method === "GET" && !m![2]) return json(200, order);
		if (order && method === "POST" && m![2] === "/cancel") {
			order.status = "cancelled";
			order.courier.history.push({ status: "cancelled", note: "Order cancelled", updated_at: "2026-12-02T10:05:00+07:00" });
			return json(200, { success: true, object: "order", id: order.id, status: "cancelled", cancellation_reason_code: body.cancellation_reason_code });
		}
		if (order && method === "GET" && m![2] === "/shipping_labels") return json(200, { ...labelResponse, shipping_label: { ...labelResponse.shipping_label, order_id: order.id } });
		return json(404, { success: false, error: `no route ${method} ${path}` });
	} as ProviderRuntime["fetch"];
}
