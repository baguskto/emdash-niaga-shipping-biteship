/**
 * Biteship order statuses mapped onto the contract's normalised ShipmentStatus. Ported from FaRaQueen's STATUS_MAP
 * (lib/fulfillment.ts), which ran in production: `rank` orders the statuses so core can refuse to move a shipment
 * backwards on a late, out-of-order webhook, and `problem` marks the ones that open a failed-delivery case. Core owns
 * those decisions; the table only carries the facts.
 *
 * Biteship's list (docs, orders overview): confirmed, scheduled, allocated, picking_up, picked, in_transit (middle
 * mile), dropping_off (last mile), delivered, on_hold, rejected, courier_not_found, return_in_transit, returned,
 * cancelled, disposed. FaRaQueen had no `in_transit` entry and grouped dropping_off with transit; the contract has a
 * separate out_for_delivery, so dropping_off maps there.
 */
import type { MessageKey, ShipmentStatus } from "emdash-niaga-commerce-contracts";

export interface BiteshipStatusInfo {
	status: ShipmentStatus;
	/** Progress order. A higher rank may replace a lower one; problems may always replace (FaRaQueen rule). */
	rank: number;
	/** The parcel needs the shop's attention (failed delivery, return, cancellation by the courier). */
	problem: boolean;
}

export const BITESHIP_STATUS: Readonly<Record<string, BiteshipStatusInfo>> = {
	confirmed: { status: "confirmed", rank: 1, problem: false },
	scheduled: { status: "confirmed", rank: 1, problem: false },
	allocated: { status: "allocated", rank: 2, problem: false },
	picking_up: { status: "picking_up", rank: 3, problem: false },
	picked: { status: "picked_up", rank: 4, problem: false },
	in_transit: { status: "in_transit", rank: 5, problem: false },
	dropping_off: { status: "out_for_delivery", rank: 5, problem: false },
	delivered: { status: "delivered", rank: 9, problem: false },
	on_hold: { status: "on_hold", rank: 6, problem: true },
	rejected: { status: "rejected", rank: 6, problem: true },
	courier_not_found: { status: "failed", rank: 2, problem: true },
	return_in_transit: { status: "returning", rank: 7, problem: true },
	returned: { status: "returned", rank: 8, problem: true },
	cancelled: { status: "cancelled", rank: 6, problem: true },
	disposed: { status: "failed", rank: 8, problem: true },
};

const normalise = (raw: unknown) => String(raw ?? "").trim().toLowerCase();

/** The normalised status, or null for a status this table does not know (core records it, but does not act on it). */
export function toShipmentStatus(raw: unknown): ShipmentStatus | null {
	return BITESHIP_STATUS[normalise(raw)]?.status ?? null;
}

export function statusInfo(raw: unknown): BiteshipStatusInfo | null {
	return BITESHIP_STATUS[normalise(raw)] ?? null;
}

/**
 * FaRaQueen's monotonic rule: a new status replaces the current one when it ranks at least as high, or when it is a
 * problem. A late "picked" after "delivered" is history only.
 */
export function movesForward(current: unknown, next: unknown): boolean {
	const n = statusInfo(next);
	if (!n) return false;
	return n.problem || n.rank >= (statusInfo(current)?.rank ?? 0);
}

/** Message code for a Biteship status, translated by the catalogues in messages.ts. */
export const statusMessage = (raw: unknown): MessageKey => {
	const s = normalise(raw);
	return BITESHIP_STATUS[s] ? { key: `biteship.status.${s}` } : { key: "biteship.status.unknown", params: { status: s || "-" } };
};
