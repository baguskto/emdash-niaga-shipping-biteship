import type { Address, ParcelItem, ProviderRuntime, RawWebhook, StoreLocale } from "emdash-niaga-commerce-contracts";

export const TEST_KEY = "biteship_test.fake-key-for-unit-tests";
export const NOW = "2026-12-02T03:00:00.000Z";

export const LOCALE: StoreLocale = {
	defaultLocale: "id-ID",
	locales: ["en", "id"],
	timeZone: "Asia/Jakarta",
	currency: "IDR",
	country: "ID",
	units: { weight: "kg", length: "cm" },
};

export interface Call {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
}

type Reply = { status?: number; body: unknown } | ((call: Call) => { status?: number; body: unknown });

/**
 * Workers' global fetch throws "Illegal invocation" when called as a method of another object. Node's does not, so
 * this stub reproduces the runtime rule: it fails unless `this` is undefined or globalThis.
 */
export function strictFetch(replies: Reply | Reply[]) {
	const queue = Array.isArray(replies) ? [...replies] : null;
	const calls: Call[] = [];
	const fn = function (this: unknown, input: string, init?: RequestInit) {
		if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
		const call: Call = {
			url: String(input),
			method: init?.method ?? "GET",
			headers: { ...(init?.headers as Record<string, string>) },
			body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
		};
		calls.push(call);
		const next = queue ? queue.shift() : (replies as Reply);
		if (!next) throw new Error(`unexpected request ${call.method} ${call.url}`);
		const r = typeof next === "function" ? next(call) : next;
		return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } }));
	};
	return { fn: fn as unknown as ProviderRuntime["fetch"], calls };
}

export function runtime(over: Partial<ProviderRuntime> & { fetch: ProviderRuntime["fetch"] }): ProviderRuntime & { logs: unknown[][] } {
	const logs: unknown[][] = [];
	return {
		log: {
			info: (...a: unknown[]) => logs.push(["info", ...a]),
			warn: (...a: unknown[]) => logs.push(["warn", ...a]),
			error: (...a: unknown[]) => logs.push(["error", ...a]),
		},
		credentials: { apiKey: TEST_KEY, webhookSecret: "s3cret" },
		settings: {
			mode: "test",
			couriers: "jne,sicepat,jnt,anteraja,idexpress",
			originName: "FaRaQueen Store",
			originPhone: "+6280000000000",
			originAddress: "Vanya Park, Jl. Boulevard Barat BSD City",
			originAreaId: "IDNP3IDNC445IDND5611IDZ15335",
			originPostalCode: "15335",
		},
		locale: LOCALE,
		now: () => new Date(NOW),
		...over,
		logs,
	};
}

export const origin: Address = {
	name: "FaRaQueen Store",
	phone: "+6280000000000",
	line1: "Vanya Park, Jl. Boulevard Barat BSD City",
	locality: "Tangerang",
	region: "Banten",
	postalCode: "15335",
	country: "ID",
	carrierAreaIds: { biteship: "IDNP3IDNC445IDND5611IDZ15335" },
};

export const destination: Address = {
	name: "Siti Aminah",
	phone: "+6281234567890",
	line1: "Jl. Dago No. 14, RT 01/RW 02",
	district: "Coblong",
	locality: "Bandung",
	region: "Jawa Barat",
	postalCode: "40132",
	country: "ID",
	carrierAreaIds: { biteship: "IDNP9IDNC22IDND300IDZ40132" },
};

export const items: ParcelItem[] = [
	{ sku: "BAILEY-HITAM-REG", name: "Bailey Cardi Rajut", variantLabel: "Hitam, Reguler", quantity: 1, unitValue: { amount: 189000, currency: "IDR" }, weightGrams: 350 },
	{ sku: "CIPUT-HITAM", name: "Inner Ciput Rajut", variantLabel: "Hitam", quantity: 2, unitValue: { amount: 25000, currency: "IDR" }, weightGrams: 50 },
];

export const webhook = (rawBody: string, headers: Record<string, string> = {}): RawWebhook => ({
	rawBody,
	headers,
	url: "https://store.test/api/webhooks/biteship",
	receivedAt: NOW,
});
