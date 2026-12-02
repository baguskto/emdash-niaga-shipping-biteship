/**
 * Biteship API v1 over the injected fetch. Auth is the raw API key in the Authorization header (no "Bearer"); test and
 * live keys share one base URL and differ by prefix (biteship_test., biteship_live.).
 */
import { errorCodeForStatus, ProviderError, type ProviderErrorCode, type ProviderRuntime } from "emdash-niaga-commerce-contracts";

import { apiKey } from "./settings.js";

export const BITESHIP_BASE_URL = "https://api.biteship.com/v1";

/** Biteship's "your plan does not include this feature" code (Shipping Label API below the Grow plan). */
export const PLAN_REQUIRED_CODE = "42200002";

export interface RequestOptions {
	method?: "GET" | "POST" | "DELETE";
	body?: unknown;
	baseUrl?: string;
}

// Biteship answers JSON with loosely typed fields; the mappers in provider.ts and labels.ts read it defensively.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/** The contract's reading of an HTTP status, refined by Biteship's plan code (Shipping Label API below Grow). */
function errorCode(status: number, vendorCode: string | undefined): { code: ProviderErrorCode; retryable: boolean } {
	if (vendorCode === PLAN_REQUIRED_CODE) return { code: "plan_required", retryable: false };
	return errorCodeForStatus(status);
}

/** Biteship's answer to a second live order with the same reference_id (sandbox, 2 Dec 2026: HTTP 400). */
export const REFERENCE_USED = "reference_id_used";
const REFERENCE_USED_TEXT = /reference id has already been used/i;

export function toProviderError(status: number, json: Json): ProviderError {
	let message = String(json?.error ?? json?.message ?? `HTTP ${status}`).slice(0, 300);
	// A booking retry whose first attempt reached Biteship: an order with this claim key already exists. Not an input
	// error: core must not book again, and Biteship offers no lookup by reference_id to API keys (403).
	if (REFERENCE_USED_TEXT.test(message)) {
		return new ProviderError("biteship", "conflict", message, { status, retryable: false, vendorCode: REFERENCE_USED });
	}
	const vendorCode = json?.code !== undefined && json?.code !== null ? String(json.code) : undefined;
	const { code, retryable } = errorCode(status, vendorCode);
	// 406 is how Biteship refuses markup or emoji in buyer text (FaRaQueen audit M8). Text is cleaned before every
	// booking, so a 406 here points at a field the cleaner does not cover yet.
	if (status === 406) message = `${message} (Biteship refuses HTML or emoji in text fields)`;
	return new ProviderError("biteship", code, message, { status, retryable, ...(vendorCode ? { vendorCode } : {}) });
}

export async function request<T = Json>(rt: ProviderRuntime, path: string, opts: RequestOptions = {}): Promise<T> {
	const key = apiKey(rt);
	// Never call the injected fetch as a method (rt.fetch(...)): if core passed the global fetch through, Workers throws
	// "Illegal invocation" when `this` is another object. A plain local call keeps `this` undefined.
	const fetcher = rt.fetch;
	const method = opts.method ?? "GET";
	let res: Response;
	try {
		res = await fetcher((opts.baseUrl ?? BITESHIP_BASE_URL) + path, {
			method,
			headers: { Authorization: key, "Content-Type": "application/json", Accept: "application/json" },
			...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
		});
	} catch (err) {
		throw new ProviderError("biteship", "upstream_unavailable", `network error on ${method} ${path.split("?")[0]}`, {
			retryable: true,
			details: String((err as Error)?.message ?? err).slice(0, 200),
		});
	}
	const json: Json = await res.json().catch(() => null);
	if (!res.ok || json?.success === false) {
		const error = toProviderError(res.status, json);
		rt.log.warn("biteship request failed", { method, path: path.split("?")[0], status: res.status, code: error.code, vendorCode: error.options.vendorCode });
		throw error;
	}
	return json as T;
}
