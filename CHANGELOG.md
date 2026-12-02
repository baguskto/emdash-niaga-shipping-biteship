# Changelog

## 0.1.1 (2 Dec 2026)

### Changed

- Declares contract `^0.3.0` as a literal (`BITESHIP_CONTRACT_RANGE`), for `emdash-niaga-commerce` 0.1.1 and
  `emdash-niaga-commerce-contracts` 0.3.0. 0.1.0 declared `^` plus the installed `CONTRACT_VERSION`, which always
  matched whatever contracts a site had, so the registry's version check could never refuse it.
- No change to the adapter. Biteship's own rules, which the contracts 0.3.0 mock now copies, stay as measured in the
  sandbox: a second live order with the same `reference_id` is a `conflict` (`reference_id_used`), a cancelled order
  frees it.

## 0.1.0 (2 Dec 2026)

First version of the Biteship shipping provider for the Niaga commerce plugins, implementing the `ShippingProvider`
contract 0.1 from `emdash-niaga-commerce-contracts`.

- Area search, live rates with a courier list and a `courier:service` filter, and the live courier catalogue.
- Booking with the core's claim key as `reference_id`. Biteship refuses a duplicate while the first order is live
  (reported as `conflict`, vendor code `reference_id_used`), so the provider declares `nativeIdempotency`.
- Cancel, tracking from the order history, and webhooks (`order.status`, `order.waybill_id`, `order.price`) with
  header-secret verification and the install test with an empty body.
- Status mapping from FaRaQueen with ranks and problem flags, plus `in_transit` and `dropping_off` as
  `out_for_delivery`.
- Label data for the store's own labels (waybill, routing code, courier and service, weights, items, no prices) and the
  official Biteship label PDF behind the `carrierLabelPdf` option (Grow plan).
- Buyer text cleaned of HTML, entities and emoji before every booking (Biteship answers 406 otherwise).
- EmDash settings form with encrypted API key and webhook secret, test and live modes that must match the key.
- Tests: ported FaRaQueen provider, courier text, webhook and label tests, the contracts conformance suite against an
  in-memory Biteship, and sandbox integration tests that run with a test key.
