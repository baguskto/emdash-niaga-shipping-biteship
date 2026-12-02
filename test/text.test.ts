/** Ported from FaRaQueen test/admin-ux.test.ts, "order detail: address edit and courier text (audit M8)". */
import { describe, expect, it } from "vitest";

import { cleanCourierText, needsCleaning } from "../src/text.js";

describe("courier text (FaRaQueen audit M8: Biteship answers 406 to HTML or emoji)", () => {
	it("cleans HTML, entities and emoji, keeps letters, digits and punctuation", () => {
		expect(cleanCourierText("Rina 🌸 <b>VIP</b>")).toBe("Rina VIP");
		expect(cleanCourierText("Jl. Melati No. 5 <br> RT 03/RW 07 😊, belakang masjid")).toBe("Jl. Melati No. 5 RT 03/RW 07, belakang masjid");
		expect(cleanCourierText("Tom &amp; Jerry &lt;3 &#39;kos&#39;")).toBe("Tom & Jerry 3 'kos'");
		expect(cleanCourierText("Siti 👩🏽‍💻 Ayu​")).toBe("Siti Ayu");
		expect(cleanCourierText("🇮🇩 Bandung")).toBe("Bandung");
		expect(cleanCourierText("Gang Kenanga III, RT 004/RW 012 (pagar hijau)")).toBe("Gang Kenanga III, RT 004/RW 012 (pagar hijau)");
		expect(cleanCourierText("Ñoño Café")).toBe("Ñoño Café");
		expect(cleanCourierText(null)).toBe("");
		expect(needsCleaning("Rina <b>VIP</b>")).toBe(true);
		expect(needsCleaning("Rina VIP")).toBe(false);
	});

	it("handles hex entities, keycaps, control characters and stray angle brackets", () => {
		expect(cleanCourierText("Blok &#x41; No.1️⃣")).toBe("Blok A No.1");
		expect(cleanCourierText("Lantai 2\tKamar\n5\u0000")).toBe("Lantai 2 Kamar 5");
		expect(cleanCourierText("<script>alert(1)</script>Rumah")).toBe("alert(1) Rumah");
		expect(cleanCourierText("a < b > c")).toBe("a b c");
		expect(cleanCourierText("&#0; &unknown;")).toBe("&unknown;");
	});
});
