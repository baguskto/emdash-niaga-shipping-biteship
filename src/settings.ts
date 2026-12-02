/**
 * The plugin's settings, as the EmDash admin form shows them (admin.settingsSchema), and the typed reader the adapter
 * uses on `rt.settings`.
 *
 * Secrets: core resolves `rt.credentials` per site, Worker secret first (BITESHIP_API_KEY, BITESHIP_WEBHOOK_SECRET),
 * then the encrypted EmDash setting of the same name (`apiKey`, `webhookSecret`, AES-GCM). The adapter never reads
 * secrets from `rt.settings` and never logs them.
 */
import { ProviderError, type ProviderRuntime } from "emdash-niaga-commerce-contracts";

/** Shape of EmDash 1.7 `SettingField` (emdash/src/plugins/types.ts), kept structural so this module stays pure. */
export type SettingFieldSpec =
	| { type: "string"; label: string; description?: string; default?: string; multiline?: boolean }
	| { type: "number"; label: string; description?: string; default?: number; min?: number; max?: number }
	| { type: "boolean"; label: string; description?: string; default?: boolean }
	| { type: "select"; label: string; description?: string; options: { value: string; label: string }[]; default?: string }
	| { type: "secret"; label: string; description?: string }
	| { type: "url"; label: string; description?: string; default?: string; placeholder?: string }
	| { type: "email"; label: string; description?: string; default?: string; placeholder?: string };

export const DEFAULT_COURIERS = "jne,sicepat,jnt,anteraja,idexpress";

/** Environment names core reads first for each credential (wrangler secret per site). */
export const CREDENTIAL_ENV = { apiKey: "BITESHIP_API_KEY", webhookSecret: "BITESHIP_WEBHOOK_SECRET" } as const;

export const settingsSchema = {
	apiKey: {
		type: "secret",
		label: "Biteship API key",
		description: "From Biteship dashboard, Integrations, API Keys. A Worker secret BITESHIP_API_KEY takes precedence.",
	},
	webhookSecret: {
		type: "secret",
		label: "Webhook signature secret",
		description: "The Signature Secret you set on the Biteship webhook. A Worker secret BITESHIP_WEBHOOK_SECRET takes precedence.",
	},
	mode: {
		type: "select",
		label: "Mode",
		description: "Test uses a biteship_test key (no real courier). Live books real pickups. The key must match the mode.",
		options: [
			{ value: "test", label: "Test" },
			{ value: "live", label: "Live" },
		],
		default: "test",
	},
	couriers: {
		type: "string",
		label: "Couriers",
		description: "Courier codes offered at checkout, comma separated (jne,sicepat,jnt,anteraja,idexpress).",
		default: DEFAULT_COURIERS,
	},
	services: {
		type: "string",
		label: "Service filter",
		description: "Optional. Only these courier:service pairs are offered, comma separated (jne:reg,jne:yes,sicepat:reg). Empty offers every service.",
		default: "",
	},
	originName: { type: "string", label: "Origin contact name", description: "Pickup contact, usually the store name." },
	originPhone: { type: "string", label: "Origin phone", description: "Pickup phone the courier calls." },
	originAddress: { type: "string", label: "Origin address", description: "Street address of the warehouse or store.", multiline: true },
	originNote: { type: "string", label: "Origin note", description: "Optional hint for the pickup courier." },
	originAreaId: {
		type: "string",
		label: "Origin Biteship area id",
		description: "From an area search, e.g. IDNP3IDNC445IDND5611IDZ15335. Preferred over the postal code.",
	},
	originPostalCode: { type: "string", label: "Origin postal code", description: "Used when no area id is set." },
	originCoordinates: {
		type: "string",
		label: "Origin coordinates",
		description: "Optional \"latitude,longitude\". Required only for instant couriers (GoSend, Grab).",
	},
	itemCategory: {
		type: "select",
		label: "Item category",
		description: "Category Biteship gets for every item.",
		options: [
			{ value: "others", label: "Others" },
			{ value: "fashion", label: "Fashion" },
			{ value: "beauty", label: "Beauty" },
			{ value: "electronic", label: "Electronic" },
			{ value: "food_and_drink", label: "Food and drink" },
			{ value: "healthcare", label: "Healthcare" },
			{ value: "household", label: "Household" },
			{ value: "sport", label: "Sport" },
		],
		default: "others",
	},
	codSettlement: {
		type: "select",
		label: "Cash on delivery settlement",
		description: "How fast Biteship pays out COD money (only used for COD bookings).",
		options: [
			{ value: "7_days", label: "7 days" },
			{ value: "5_days", label: "5 days" },
			{ value: "3_days", label: "3 days" },
		],
		default: "7_days",
	},
} satisfies Record<string, SettingFieldSpec>;

export interface BiteshipSettings {
	mode: "test" | "live";
	couriers: string[];
	/** "courier:service" pairs, lower case. Empty means no filter. */
	services: string[];
	origin: {
		name: string;
		phone: string;
		address: string;
		note: string;
		areaId: string;
		postalCode: string;
		coordinates?: { lat: number; lng: number };
	};
	itemCategory: string;
	codSettlement: "7_days" | "5_days" | "3_days";
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

export const splitList = (v: unknown): string[] =>
	(Array.isArray(v) ? v.map(str) : str(v).split(","))
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);

export function parseCoordinates(v: unknown): { lat: number; lng: number } | undefined {
	const m = str(v).match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
	if (!m) return undefined;
	const lat = Number(m[1]);
	const lng = Number(m[2]);
	return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

export function readSettings(rt: Pick<ProviderRuntime, "settings">): BiteshipSettings {
	const s = rt.settings ?? {};
	const mode = str(s.mode) === "live" ? "live" : "test";
	const settle = str(s.codSettlement);
	const coordinates = parseCoordinates(s.originCoordinates);
	return {
		mode,
		couriers: splitList(s.couriers ?? DEFAULT_COURIERS),
		services: splitList(s.services),
		origin: {
			name: str(s.originName),
			phone: str(s.originPhone),
			address: str(s.originAddress),
			note: str(s.originNote),
			areaId: str(s.originAreaId),
			postalCode: str(s.originPostalCode),
			...(coordinates ? { coordinates } : {}),
		},
		itemCategory: str(s.itemCategory) || "others",
		codSettlement: settle === "5_days" || settle === "3_days" ? settle : "7_days",
	};
}

/** "sandbox" for biteship_test keys, "live" for biteship_live keys, undefined for anything else. */
export function keyMode(key: string): "sandbox" | "live" | undefined {
	if (key.startsWith("biteship_test.")) return "sandbox";
	if (key.startsWith("biteship_live.")) return "live";
	return undefined;
}

/**
 * The API key for this call. Refuses a key that contradicts the mode setting, so a store switched to live never books
 * test parcels by accident, and a test setup never books a real pickup.
 */
export function apiKey(rt: Pick<ProviderRuntime, "credentials" | "settings">): string {
	const key = (rt.credentials?.apiKey ?? "").trim();
	if (!key) throw new ProviderError("biteship", "not_configured", "API key is not set");
	const mode = readSettings(rt).mode;
	const km = keyMode(key);
	if ((mode === "live" && km === "sandbox") || (mode === "test" && km === "live")) {
		throw new ProviderError("biteship", "not_configured", `the API key is a ${km === "sandbox" ? "test" : "live"} key but mode is ${mode}`, {
			vendorCode: "mode_mismatch",
		});
	}
	return key;
}
