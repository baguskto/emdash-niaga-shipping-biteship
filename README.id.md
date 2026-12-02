# Niaga Shipping: Biteship untuk EmDash Commerce

[English](README.md)

`emdash-niaga-shipping-biteship` adalah penyedia pengiriman Biteship untuk plugin commerce Niaga di
[EmDash](https://github.com/emdash-cms/emdash). Toko EmDash jadi punya ongkir kurir langsung (JNE, J&T, SiCepat,
AnterAja, ID Express, GoSend, Grab dan sekitar dua puluh lainnya), pemesanan kurir dengan penjemputan atau drop-off,
pembatalan, pelacakan lewat webhook dan polling, serta data kurir untuk mencetak label pengiriman.

**Status: 0.1, masih dikembangkan.** Adapter sudah lengkap dan diuji ke sandbox Biteship. Core commerce yang
memanggilnya (`emdash-niaga-commerce`) masih dibangun, jadi toko belum bisa memakainya dari awal sampai akhir.

## Posisinya di sistem

Plugin ini adapter tanpa state yang mengimplementasikan kontrak `ShippingProvider` dari
[`emdash-niaga-commerce-contracts`](https://github.com/baguskto/emdash-niaga-commerce/tree/main/packages/contracts).
Versi 0.1.1 menyatakan contract `^0.3.0` (`emdash-niaga-commerce` 0.1.1); 0.1.0 untuk contract 0.2 (core 0.1.0).
Semua data dan keputusan ada di core: core menyimpan cache ongkir, mengklaim pemesanan sebelum memanggil `book()`,
menyimpan pengiriman, dan menggerakkan status pesanan dari webhook. Adapter hanya berbicara dengan Biteship lewat
`fetch`, kredensial dan pengaturan yang diberikan core. Adapter tidak pernah mengimpor `cloudflare:workers` dan tidak
menyentuh D1, sehingga kode yang sama jalan di Worker, di tes, dan nanti di plugin EmDash versi sandbox.

```
checkout  -> core -> quoteRates()  -> POST /v1/rates/couriers
admin     -> core (baris klaim) -> book() -> POST /v1/orders (reference_id = kunci klaim dari core)
Biteship  -> /api/webhooks/biteship (core) -> verifyWebhook() + parseWebhook() -> core menerapkan status
cron      -> core -> track()       -> GET /v1/orders/:id
cetak     -> core -> labelData()   -> GET /v1/orders/:id -> print station mencetak label milik toko
```

## Instalasi

Paket belum ada di npm. Sampai rilis pertama, pasang dari GitHub:

```bash
pnpm add github:baguskto/emdash-niaga-shipping-biteship \
  "github:baguskto/emdash-niaga-commerce#path:/packages/contracts"
```

pnpm hanya mau mem-build paket git saat instalasi kalau diizinkan, jadi tambahkan keduanya ke `allowBuilds` di
`pnpm-workspace.yaml` (pnpm mencetak kunci persisnya saat instalasi pertama). Setelah rilis di npm cukup:

```bash
pnpm add emdash-niaga-shipping-biteship emdash-niaga-commerce-contracts
```

Kebutuhan: EmDash 1.7 atau 1.8, Node 22 ke atas untuk build, dan Cloudflare Workers Paid untuk toko (situs EmDash
dengan plugin native lebih besar dari batas 3 MiB paket gratis).

## Memasang di situs

`astro.config.mjs`:

```js
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { niagaShippingBiteship } from "emdash-niaga-shipping-biteship";
// Core commerce (emdash-niaga-commerce) dipasang di sebelahnya setelah dirilis.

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
					// Nama header yang diisi sebagai "Signature Key" di webhook Biteship. Default "x-niaga-signature".
					webhookHeader: "x-niaga-signature",
					// Hanya kalau paket Biteship mencakup Shipping Label API (Grow ke atas). Default false.
					carrierLabelPdf: false,
				}),
				// niagaCommerce(), dari emdash-niaga-commerce
			],
		}),
	],
});
```

Urutan plugin tidak berpengaruh: provider mendaftarkan diri ke registry commerce saat EmDash menyalakan plugin.

### Secret

Pasang secret per situs sebagai Worker secret. Core membaca ini lebih dulu, lalu memakai field terenkripsi di halaman
pengaturan plugin sebagai cadangan:

```bash
npx wrangler secret put BITESHIP_API_KEY          # biteship_test.... untuk mode uji, biteship_live.... untuk live
npx wrangler secret put BITESHIP_WEBHOOK_SECRET   # Signature Secret dari webhook Biteship
```

Adapter menolak key yang tidak cocok dengan mode (key uji di mode live atau sebaliknya), jadi toko tidak pernah
memesan paket uji secara tidak sengaja, dan situs staging tidak pernah memanggil kurir sungguhan. Key dan secret
tidak pernah dicatat di log dan tidak pernah muncul di pesan error.

### Pengaturan (admin EmDash, Plugins, Niaga Shipping: Biteship)

| Pengaturan | Fungsinya |
| --- | --- |
| API key, Webhook signature secret | Cadangan terenkripsi untuk dua Worker secret di atas |
| Mode | `test` atau `live`. Harus cocok dengan awalan key |
| Couriers | Kode kurir yang ditawarkan di checkout, dipisah koma. Default `jne,sicepat,jnt,anteraja,idexpress` |
| Service filter | Opsional, daftar `kurir:layanan` yang boleh, misalnya `jne:reg,jne:yes,sicepat:reg` |
| Nama kontak, telepon, alamat, catatan asal | Data penjemputan yang dikirim di setiap pemesanan kalau core tidak mengirimnya |
| Area id Biteship asal, kode pos asal | Lokasi paket berangkat. Area id lebih diutamakan; cari lewat pencarian area |
| Koordinat asal | `latitude,longitude`, hanya untuk kurir instan (GoSend, Grab) |
| Kategori barang | Kategori yang dikirim ke Biteship untuk setiap barang (`others`, `fashion`, ...) |
| Pencairan COD | `7_days`, `5_days` atau `3_days`, hanya untuk pemesanan COD |

Admin bisa mengisi filter kurir dari daftar langsung: `provider.listCouriers(rt)` memanggil `GET /v1/couriers` dan
mengembalikan semua kurir dan layanan yang bisa dipakai akun.

### Webhook di dashboard Biteship

1. Dashboard Biteship, Integrations, Webhook, tambah webhook.
2. URL: `https://<toko anda>/api/webhooks/biteship` (route yang dipasang core commerce).
3. Event: `order.status`, `order.waybill_id`, `order.price`.
4. Signature Key: nama header dari `webhookHeader` (default `x-niaga-signature`). Signature Secret: nilai
   `BITESHIP_WEBHOOK_SECRET`.
5. Nyalakan retry. Default-nya mati, dan pengiriman webhook yang gagal baru tertangkap oleh cron pelacakan.

Saat disimpan, Biteship mengirim permintaan uji dengan body kosong. Adapter menerimanya (tidak ada isi yang perlu
diproses), jadi webhook bisa disimpan tanpa cek secret. Setiap pengiriman sungguhan wajib membawa header tersebut.

Biteship tidak menandatangani body, jadi header yang benar membuktikan pengirimnya, bukan isinya: verdict-nya
`trust: "token"`.

## Label: label sendiri sebagai default, PDF Biteship di paket Grow

`labelData()` mengembalikan semua yang dibutuhkan print station Niaga untuk mencetak label milik toko: nomor resi dan
barcode Code 128-nya, kurir dan layanan, kode routing (sortir hub) kalau kurir mengirimnya, tanda COD dan asuransi,
berat total, serta daftar barang dengan beratnya. Tidak pernah ada harga atau ongkir di dalamnya.

PDF label resmi Biteship (`GET /v1/orders/:id/shipping_labels`, 10 x 15 cm) hanya tersedia di **paket Grow ke atas**.
Default-nya mati. Kalau punya paketnya, isi `carrierLabelPdf: true` di `astro.config.mjs`; provider lalu menyatakan
kapabilitas `carrierLabelPdf` dan `carrierLabelPdf()` mengembalikan tautan PDF, tanpa ongkir dan nilai asuransi, dan
nama penerima tidak disensor (kurir membutuhkannya). Tanpa paket itu Biteship menjawab 422 (`42200002`), yang
dilaporkan adapter sebagai `plan_required`; selama PDF masih dibuat Biteship menjawab 503, dilaporkan sebagai
`upstream_unavailable` yang boleh dicoba ulang. Akun sandbox Biteship menjawab `plan_required` pada 2 Des 2026.

## Perilaku yang perlu diketahui

- **Teks bersih untuk kurir.** Biteship menjawab HTTP 406 kalau ada HTML atau emoji di nama, alamat dan catatan
  (pelajaran dari FaRaQueen). Setiap teks yang dikirim adapter dibersihkan dulu: tag, entity, emoji, karakter
  zero-width dan kontrol dibuang, huruf beraksen tetap. Pesanan di toko tetap menyimpan apa yang diketik pembeli.
  `needsCleaning()` membantu admin melihat bedanya sebelum memesan kurir.
- **Pemesanan idempoten.** Kunci klaim dari core dikirim ke Biteship sebagai `reference_id`. Biteship menolak order
  kedua yang masih aktif dengan `reference_id` yang sama (HTTP 400, diukur di sandbox), dan adapter melaporkannya
  sebagai `conflict` dengan vendor code `reference_id_used`, jadi percobaan ulang setelah respons hilang tidak bisa
  memesan dua kali. Order yang dibatalkan melepas `reference_id`-nya, jadi core bisa memesan ulang dengan kunci
  klaim yang sama setelah pembatalan. Biteship tidak menyediakan pencarian order lewat `reference_id` untuk API key,
  jadi saat terjadi conflict admin mengecek dashboard Biteship.
- **Status.** Status Biteship dipetakan ke daftar status kontrak, dengan peringkat dari FaRaQueen agar core tidak
  pernah memundurkan pengiriman karena webhook yang datang terlambat:

  | Biteship | Kontrak | Peringkat | Masalah |
  | --- | --- | --- | --- |
  | confirmed, scheduled | confirmed | 1 | |
  | allocated | allocated | 2 | |
  | picking_up | picking_up | 3 | |
  | picked | picked_up | 4 | |
  | in_transit | in_transit | 5 | |
  | dropping_off | out_for_delivery | 5 | |
  | delivered | delivered | 9 | |
  | on_hold | on_hold | 6 | ya |
  | rejected | rejected | 6 | ya |
  | cancelled | cancelled | 6 | ya |
  | courier_not_found | failed | 2 | ya |
  | return_in_transit | returning | 7 | ya |
  | returned | returned | 8 | ya |
  | disposed | failed | 8 | ya |

  Status yang tidak dikenal di webhook menjadi event `ignored`; di riwayat pelacakan status itu memakai status
  terakhir yang dikenal.
- **Uang.** Hanya IDR, rupiah bulat. Mata uang lain ditolak sebelum memanggil Biteship.
- **Error.** Semua error berupa `ProviderError` dengan kode kontrak: `unauthorized`, `invalid_request`, `not_found`,
  `conflict`, `rate_limited` dan `upstream_unavailable` (keduanya boleh dicoba ulang), `plan_required`,
  `not_configured`.

## Memakai adapter tanpa EmDash

Provider ini TypeScript biasa dengan runtime yang disuntikkan, jadi core lain bisa memakainya, dan polanya bisa
ditiru untuk EasyPost, Shippo atau kurir lain:

```ts
import { createBiteshipProvider } from "emdash-niaga-shipping-biteship/provider";

const biteship = createBiteshipProvider({ webhookHeader: "x-niaga-signature" });
const rates = await biteship.quoteRates(runtime, { origin, destination, items, couriers: ["jne", "sicepat"] });
```

`runtime` adalah `ProviderRuntime`: `fetch`, `credentials` (`apiKey`, `webhookSecret`), `settings` (kunci di tabel
pengaturan), locale toko, logger dan jam.

## Pengembangan

```bash
pnpm install
pnpm typecheck
pnpm test            # unit test, tes FaRaQueen yang di-port, suite conformance dari paket contracts
pnpm build
```

Tes sandbox memanggil API Biteship sungguhan dengan key **uji** (key live ditolak). Tes ini mencari area, mengambil
ongkir di empat rute, memesan satu order lalu langsung membatalkannya. Tes dilewati kalau tidak ada key, jadi CI tetap
offline kecuali workflow dijalankan manual dengan secret repo `BITESHIP_TEST_KEY`.

```bash
BITESHIP_TEST_KEY=biteship_test.... pnpm test:sandbox
# BITESHIP_SANDBOX_PROBE=1 sekalian mengecek aturan reference_id (memesan dan membatalkan dua order lagi)
# BITESHIP_SANDBOX_REPORT=report.json menulis hasilnya (tanpa key)
```

## Keluarga Niaga

| Plugin | Fungsinya |
| --- | --- |
| [emdash-niaga-commerce](https://github.com/baguskto/emdash-niaga-commerce) | Toko: produk, varian, stok, keranjang, checkout, pesanan, voucher, admin; juga paket contracts |
| [emdash-niaga-payment-mayar](https://github.com/baguskto/emdash-niaga-payment-mayar) | Pembayaran: QRIS, virtual account dan e-wallet lewat Mayar |
| [emdash-niaga-shipping-biteship](https://github.com/baguskto/emdash-niaga-shipping-biteship) | Pengiriman: ongkir langsung, pemesanan kurir, label dan pelacakan lewat Biteship |
| [emdash-niaga-autoprint](https://github.com/baguskto/emdash-niaga-autoprint) | Cetak otomatis label, invoice dan packing slip di printer thermal |

## Lisensi

MIT
