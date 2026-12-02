/**
 * Biteship responses shaped from the API reference (orders, rates, couriers, maps, shipping labels) and FaRaQueen's
 * stored shipment rows. Ids and waybills are fake.
 */
export const areasResponse = {
	success: true,
	object: "area",
	areas: [
		{
			id: "IDNP9IDNC22IDND300IDZ40132",
			name: "Coblong, Bandung, Jawa Barat. 40132",
			country_name: "Indonesia",
			country_code: "ID",
			administrative_division_level_1_name: "Jawa Barat",
			administrative_division_level_2_name: "Bandung",
			administrative_division_level_3_name: "Coblong",
			postal_code: 40132,
		},
	],
};

export const couriersResponse = {
	success: true,
	object: "courier",
	couriers: [
		{ available_for_cash_on_delivery: true, courier_name: "JNE", courier_code: "jne", courier_service_name: "Reguler", courier_service_code: "reg", description: "Layanan reguler", service_type: "standard", shipping_type: "parcel", shipment_duration_range: "2 - 3", shipment_duration_unit: "days" },
		{ available_for_cash_on_delivery: false, courier_name: "JNE", courier_code: "jne", courier_service_name: "Yakin Esok Sampai", courier_service_code: "yes", description: "Besok sampai", service_type: "overnight", shipping_type: "parcel", shipment_duration_range: "1", shipment_duration_unit: "days" },
		{ available_for_cash_on_delivery: false, courier_name: "Grab", courier_code: "grab", courier_service_name: "Instant", courier_service_code: "instant", description: "On Demand Instant (bike)", service_type: "same_day", shipping_type: "parcel", shipment_duration_range: "1 - 3", shipment_duration_unit: "hours" },
	],
};

const pricing = (over: Record<string, unknown>) => ({
	available_collection_method: ["pickup"],
	available_for_cash_on_delivery: false,
	available_for_proof_of_delivery: false,
	available_for_instant_waybill_id: true,
	available_for_insurance: true,
	company: "jne",
	courier_name: "JNE",
	courier_code: "jne",
	courier_service_name: "Reguler",
	courier_service_code: "reg",
	currency: "IDR",
	description: "Layanan reguler",
	duration: "2 - 3 days",
	shipment_duration_range: "2 - 3",
	shipment_duration_unit: "days",
	service_type: "standard",
	shipping_type: "parcel",
	price: 18000,
	type: "reg",
	...over,
});

export const ratesResponse = {
	success: true,
	object: "courier_pricing",
	message: "Success to retrieve courier pricing",
	pricing: [
		pricing({ courier_service_name: "Yakin Esok Sampai", courier_service_code: "yes", service_type: "overnight", duration: "1 days", shipment_duration_range: "1", price: 31000, type: "yes" }),
		pricing({ available_for_cash_on_delivery: true }),
		pricing({ company: "sicepat", courier_name: "SiCepat", courier_code: "sicepat", courier_service_name: "SIUNTUNG", courier_service_code: "reg", price: 16500, available_for_cash_on_delivery: true }),
		pricing({ company: "grab", courier_name: "Grab", courier_code: "grab", courier_service_name: "Instant", courier_service_code: "instant", service_type: "instant", shipment_duration_range: "1 - 3", shipment_duration_unit: "hours", price: 45000 }),
	],
};

export const orderCreated = {
	success: true,
	message: "Order successfully created",
	object: "order",
	id: "6745bf0e6b4f2c0012ab34cd",
	draft_order_id: null,
	shipper: { name: "FaRaQueen Store", phone: "6280000000000", email: null, organization: null },
	origin: { contact_name: "FaRaQueen Store", contact_phone: "6280000000000", address: "Vanya Park, Jl. Boulevard Barat BSD City", note: null, postal_code: 15335 },
	destination: {
		contact_name: "Siti Aminah",
		contact_phone: "6281234567890",
		address: "Jl. Dago No. 14, RT 01/RW 02",
		note: null,
		postal_code: 40132,
		cash_on_delivery: { id: null, amount: 0, fee: 0, note: null, type: null },
	},
	courier: {
		tracking_id: "6745bf0e6b4f2c0012ab34ce",
		waybill_id: "JNE0012345678",
		company: "jne",
		name: null,
		phone: null,
		type: "reg",
		link: "https://track.biteship.com/6745bf0e6b4f2c0012ab34ce",
		insurance: { amount: 0, fee: 0, note: "" },
		routing_code: "CGK-BDO 01",
	},
	delivery: { datetime: "2026-12-02T10:00+07:00", note: null, type: "now", distance: null, distance_unit: "kilometer" },
	reference_id: "FQ-2612-0001",
	items: [
		{ name: "Bailey Cardi Rajut Hitam, Reguler", description: "Hitam, Reguler", sku: "BAILEY-HITAM-REG", value: 189000, quantity: 1, weight: 350 },
		{ name: "Inner Ciput Rajut Hitam", description: "Hitam", sku: "CIPUT-HITAM", value: 25000, quantity: 2, weight: 50 },
	],
	extra: [],
	currency: "IDR",
	price: 18000,
	metadata: {},
	note: "FQ-2612-0001",
	status: "confirmed",
};

export const orderRetrieved = {
	...orderCreated,
	message: "Order successfully retrieved",
	status: "dropping_off",
	courier: {
		...orderCreated.courier,
		history: [
			{ service_type: "reg", status: "confirmed", note: "Order has been confirmed. Locating nearest driver to pickup.", updated_at: "2026-12-02T10:00:00+07:00" },
			{ service_type: "reg", status: "allocated", note: "Courier has been allocated. Waiting to pick up.", updated_at: "2026-12-02T11:00:00+07:00" },
			{ service_type: "reg", status: "picked", note: "Paket diambil kurir", updated_at: "2026-12-02T15:00:00+07:00" },
			{ service_type: "reg", status: "sorting_center", note: "Paket di hub Bandung", updated_at: "2026-12-03T02:00:00+07:00" },
			{ service_type: "reg", status: "dropping_off", note: "Kurir menuju alamat", updated_at: "2026-12-03T09:00:00+07:00" },
		],
	},
};

export const cancelled = {
	success: true,
	message: "Order successfully deleted",
	object: "order",
	id: "6745bf0e6b4f2c0012ab34cd",
	status: "cancelled",
	cancellation_reason_code: "others",
	cancellation_reason: "Buyer changed the address",
};

export const labelResponse = {
	success: true,
	code: 20000000,
	message: "Shipping label retrieved successfully",
	shipping_label: { id: "lbl", order_id: "ord_1", paper_size: "10x15cm", censor_receiver_name: false, file_url: "https://files.biteship.example/lbl.pdf" },
};

export const planError = { success: false, code: 42200002, error: "This feature is not available on your current subscription plan." };
