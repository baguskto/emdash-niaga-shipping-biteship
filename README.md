# Niaga Shipping: Biteship for EmDash Commerce

[Bahasa Indonesia](README.id.md)

`emdash-niaga-shipping-biteship` is the Biteship shipping provider for the Niaga commerce plugins on
[EmDash](https://github.com/emdash-cms/emdash). It gives an EmDash store live courier rates (JNE, J&T, SiCepat,
AnterAja, ID Express, GoSend, Grab and about twenty more), booking with a pickup or drop-off, cancellation,
tracking by webhook and by polling, and the carrier data for printed shipping labels.

**Status: 0.1, in development.** The adapter is complete and tested against the Biteship sandbox. The commerce core
that calls it (`emdash-niaga-commerce`) is still being built, so a store cannot use it end to end yet.

## How it fits

The plugin is a stateless adapter that implements the `ShippingProvider` contract from
[`emdash-niaga-commerce-contracts`](https://github.com/baguskto/emdash-niaga-commerce/tree/main/packages/contracts).
Version 0.1.1 declares contract `^0.3.0` (`emdash-niaga-commerce` 0.1.1); 0.1.0 is for contract 0.2 (core 0.1.0).
The commerce core owns every row and decision: it caches rates, claims a booking before calling `book()`, stores the
shipment, and moves the order on webhooks. The adapter only talks to Biteship through the `fetch`, credentials and
settings the core hands it. It never imports `cloudflare:workers` and never touches D1, so the same code runs in a
Worker, in tests, and later in a sandboxed EmDash plugin.

```
checkout  -> core -> quoteRates()  -> POST /v1/rates/couriers
admin     -> core (claim row) -> book() -> POST /v1/orders (reference_id = core's claim key)
Biteship  -> /api/webhooks/biteship (core) -> verifyWebhook() + parseWebhook() -> core applies the status
cron      -> core -> track()       -> GET /v1/orders/:id
print     -> core -> labelData()   -> GET /v1/orders/:id -> print station renders the store's own label
```

## Install

The packages are not on npm yet. Until the first release, install them from GitHub:

```bash
pnpm add github:baguskto/emdash-niaga-shipping-biteship \
  "github:baguskto/emdash-niaga-commerce#path:/packages/contracts"
```

pnpm builds git packages on install only when you allow it, so add both to `allowBuilds` in `pnpm-workspace.yaml`
(pnpm prints the exact key on the first install). After the npm release it is:

```bash
pnpm add emdash-niaga-shipping-biteship emdash-niaga-commerce-contracts
```

Requirements: EmDash 1.7 or 1.8, Node 22 or later for builds, and a Cloudflare Workers Paid plan for the store
(an EmDash site with native plugins is larger than the free plan's 3 MiB limit).

## Wire it into the site

`astro.config.mjs`:

```js
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { niagaShippingBiteship } from "emdash-niaga-shipping-biteship";
// The commerce core (emdash-niaga-commerce) registers next to it once it is released.

export default defineConfig({
	output: "server",
	adapter: cloudflare(),
	integrations: [
		react(),
		emdash({
			database: d1({ binding: "DB", session: "auto" }),
			storage: r2({ binding: "MEDIA" }),
			plugins: [
				niagaShippingBiteship({
					// Header name you enter as "Signature Key" on the Biteship webhook. Default "x-niaga-signature".
					webhookHeader: "x-niaga-signature",
					// Only with a Biteship plan that includes the Shipping Label API (Grow and up). Default false.
					carrierLabelPdf: false,
				}),
				// niagaCommerce(), from emdash-niaga-commerce
			],
		}),
	],
});
```

Plugin order does not matter: the provider registers itself in the commerce registry when EmDash starts the plugin.

### Secrets

Set the secrets per site as Worker secrets. The core reads these first and falls back to the encrypted fields of the
plugin's settings page:

```bash
npx wrangler secret put BITESHIP_API_KEY          # biteship_test.... for test mode, biteship_live.... for live
npx wrangler secret put BITESHIP_WEBHOOK_SECRET   # the Signature Secret of the Biteship webhook
```

The adapter refuses a key that does not match the mode setting (a test key in live mode or the reverse), so a store
never books test parcels by accident or real pickups from a staging site. Keys and secrets are never logged and never
appear in errors.

### Settings (EmDash admin, Plugins, Niaga Shipping: Biteship)

| Setting | What it does |
| --- | --- |
| API key, Webhook signature secret | Encrypted fallbacks for the two Worker secrets above |
| Mode | `test` or `live`. Must match the key prefix |
| Couriers | Courier codes offered at checkout, comma separated. Default `jne,sicepat,jnt,anteraja,idexpress` |
| Service filter | Optional `courier:service` allow list, for example `jne:reg,jne:yes,sicepat:reg` |
| Origin contact name, phone, address, note | Pickup details sent with every booking when the core does not pass them |
| Origin Biteship area id, postal code | Where parcels leave from. The area id is preferred; find it with an area search |
| Origin coordinates | `latitude,longitude`, needed only for instant couriers (GoSend, Grab) |
| Item category | Category sent to Biteship for every item (`others`, `fashion`, ...) |
| Cash on delivery settlement | `7_days`, `5_days` or `3_days`, used for COD bookings only |

The admin can fill the courier filter from the live list: `provider.listCouriers(rt)` calls `GET /v1/couriers` and
returns every courier and service the account can use.

### Webhook in the Biteship dashboard

1. Biteship dashboard, Integrations, Webhook, add a webhook.
2. URL: `https://<your store>/api/webhooks/biteship` (the route the commerce core injects).
3. Events: `order.status`, `order.waybill_id`, `order.price`.
4. Signature Key: the header name from `webhookHeader` (default `x-niaga-signature`). Signature Secret: the value of
   `BITESHIP_WEBHOOK_SECRET`.
5. Switch retries on. They are off by default, and a missed delivery is otherwise only caught by the tracking cron.

When you save it, Biteship sends a test request with an empty body. The adapter accepts it (it carries nothing to
act on), so the webhook saves without a secret check. Every real delivery must carry the header.

Biteship does not sign the body, so a valid header proves the sender, not the content: the verdict is `trust: "token"`.

## Labels: own labels by default, the Biteship PDF on the Grow plan

`labelData()` returns what the Niaga print station needs to print the store's own label: waybill and its Code 128
barcode, courier and service, routing (hub sort) code when the courier sends one, COD and insurance marks, total
weight and the items with their weights. It never contains a price or the shipping fee.

Biteship's official label PDF (`GET /v1/orders/:id/shipping_labels`, 10 x 15 cm) is only available on the **Grow plan
or higher**. It is off by default. With the plan, set `carrierLabelPdf: true` in `astro.config.mjs`; the provider then
declares the `carrierLabelPdf` capability and `carrierLabelPdf()` returns a link to the PDF, without the shipping fee or
insurance amount and with the recipient name uncensored (the courier needs it). Without the plan Biteship answers
422 (`42200002`), which the adapter reports as `plan_required`; while the PDF is still being generated it answers 503,
reported as a retryable `upstream_unavailable`. The Biteship sandbox account answered `plan_required` on 2 Dec 2026.

## Behaviour worth knowing

- **Clean text for couriers.** Biteship answers HTTP 406 to HTML or emoji in names, addresses and notes (a lesson from
  FaRaQueen). Every text the adapter sends is cleaned first: tags, entities, emoji, zero-width and control characters
  are removed, accented letters stay. The order in the store keeps what the buyer typed. `needsCleaning()` lets the
  admin see the difference before booking.
- **Idempotent booking.** The core's claim key goes to Biteship as `reference_id`. Biteship refuses a second live order
  with the same `reference_id` (HTTP 400, measured in the sandbox), which the adapter reports as `conflict` with
  vendor code `reference_id_used`, so a retry after a lost response cannot book twice. A cancelled order frees its
  `reference_id`, so the core can rebook the same claim key after a cancel. Biteship offers no lookup by
  `reference_id` to API keys, so on a conflict the admin checks the Biteship dashboard.
- **Statuses.** Biteship's statuses map onto the contract's normalised list, with FaRaQueen's ranks so the core never
  moves a shipment backwards on a late webhook:

  | Biteship | Contract | Rank | Problem |
  | --- | --- | --- | --- |
  | confirmed, scheduled | confirmed | 1 | |
  | allocated | allocated | 2 | |
  | picking_up | picking_up | 3 | |
  | picked | picked_up | 4 | |
  | in_transit | in_transit | 5 | |
  | dropping_off | out_for_delivery | 5 | |
  | delivered | delivered | 9 | |
  | on_hold | on_hold | 6 | yes |
  | rejected | rejected | 6 | yes |
  | cancelled | cancelled | 6 | yes |
  | courier_not_found | failed | 2 | yes |
  | return_in_transit | returning | 7 | yes |
  | returned | returned | 8 | yes |
  | disposed | failed | 8 | yes |

  An unknown status in a webhook becomes an `ignored` event; in tracking history it keeps the last known status.
- **Money.** IDR only, integer rupiah. Any other currency is refused before calling Biteship.
- **Errors.** Everything throws `ProviderError` with a contract code: `unauthorized`, `invalid_request`, `not_found`,
  `conflict`, `rate_limited` and `upstream_unavailable` (both retryable), `plan_required`, `not_configured`.

## Using the adapter without EmDash

The provider is plain TypeScript with an injected runtime, so other cores can use it, and it shows the adapter pattern
for EasyPost, Shippo or another carrier:

```ts
import { createBiteshipProvider } from "emdash-niaga-shipping-biteship/provider";

const biteship = createBiteshipProvider({ webhookHeader: "x-niaga-signature" });
const rates = await biteship.quoteRates(runtime, { origin, destination, items, couriers: ["jne", "sicepat"] });
```

`runtime` is a `ProviderRuntime`: `fetch`, `credentials` (`apiKey`, `webhookSecret`), `settings` (the keys in the
settings table), the store locale, a logger and a clock.

## Development

```bash
pnpm install
pnpm typecheck
pnpm test            # unit tests, ported FaRaQueen tests, the contracts conformance suite
pnpm build
```

Sandbox tests call the real Biteship API with a **test** key (a live key is refused). They search areas, quote rates on
four routes, book one order and cancel it right away. They are skipped without a key, so CI stays offline unless you
run the workflow by hand with the `BITESHIP_TEST_KEY` repository secret.

```bash
BITESHIP_TEST_KEY=biteship_test.... pnpm test:sandbox
# BITESHIP_SANDBOX_PROBE=1 also checks the reference_id rules (books and cancels two more orders)
# BITESHIP_SANDBOX_REPORT=report.json writes the results (never the key)
```

## The Niaga family

| Plugin | What it does |
| --- | --- |
| [emdash-niaga-commerce](https://github.com/baguskto/emdash-niaga-commerce) | The store: products, variants, stock, cart, checkout, orders, vouchers, admin; also the contracts package |
| [emdash-niaga-payment-mayar](https://github.com/baguskto/emdash-niaga-payment-mayar) | Payments: QRIS, virtual accounts and e-wallets through Mayar |
| [emdash-niaga-shipping-biteship](https://github.com/baguskto/emdash-niaga-shipping-biteship) | Shipping: live courier rates, booking, labels and tracking through Biteship |
| [emdash-niaga-autoprint](https://github.com/baguskto/emdash-niaga-autoprint) | Auto-print labels, invoices and packing slips on a thermal printer |

## Licence

MIT
