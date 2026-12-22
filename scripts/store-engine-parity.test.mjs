// node --test scripts/store-engine-parity.test.mjs   (SMP store engine Phase 2, plan 3fb, pmseoaeo 2026-11-13)
// PARITY GATE for the engine extraction: the Stripe Checkout request /dvc-checkout sends for a fixed set of carts must
// stay BYTE-IDENTICAL (body, and the order of every Stripe call) to the golden recorded BEFORE the extraction.
// Record the golden on the pre-extraction code only:  STORE_ENGINE_GOLDEN=write node --test scripts/store-engine-parity.test.mjs

import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the synced SMP engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const GOLDEN = new URL('./fixtures/store-engine-golden.json', import.meta.url);
export const CARTS = [
	{
		id: 'bible-us-volume',
		counts: { 'moms-hb': 12 },
		email: 'x@y.co',
		country: 'US',
		repeat: true,
	},
	{ id: 'bible-us-first-order', counts: { 'moms-hb': 1 }, email: 'new@y.co', country: 'US' },
	{ id: 'book-us', counts: { 'who-am-i-pb': 2 }, email: 'new@y.co', country: 'US' },
	{
		id: 'mixed-us-first-order',
		counts: { 'moms-pb': 1, 'beloved-identity-pb': 1, 'who-am-i-hb': 1 },
		email: 'new@y.co',
		country: 'US',
		returnPath: '/books/who-am-i/',
	},
	// IN, not PH: PH is the Buyandship forwarder route since 2026-12-03 (Kevin ~21:15Z, SMP a1201ee); IN is the same direct
	// far-band row PH had (landed, fee, delivery estimates, expedited price identical), so the golden only renames the country
	{ id: 'far-band-first-order', counts: { 'moms-hb': 3 }, email: 'new@y.co', country: 'IN' },
	{ id: 'far-band-bulk-refused', counts: { 'moms-hb': 10 }, email: 'new@y.co', country: 'IN' },
	{
		id: 'intl-gb-mixed-handling',
		counts: { 'moms-hb': 2, 'moms-pb': 3 },
		email: 'new@y.co',
		country: 'GB',
		returnPath: '/print/order/',
	},
	{
		id: 'intl-gb-volume-repeat',
		counts: { 'moms-pb': 30 },
		email: 'x@y.co',
		country: 'GB',
		repeat: true,
	},
	{ id: 'book-abroad', counts: { 'beloved-identity-pb': 1 }, email: 'new@y.co', country: 'DE' },
	{ id: 'empty', counts: {}, email: 'new@y.co', country: 'US' },
	{
		id: 'no-email',
		counts: { 'moms-pb': 5 },
		email: '',
		country: 'US',
		returnPath: '/bibles/spanish-bible/',
	},
];

async function run(c) {
	const calls = [];
	let body = '';
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		calls.push(`${init?.method ?? 'GET'} ${u}`);
		const j = (o) => new Response(JSON.stringify(o), { status: 200 });
		if (u.includes('promotion_codes'))
			return j({ data: [{ id: 'promo_1', coupon: { valid: true, percent_off: 15 } }] });
		if (u.includes('checkout/sessions') && init?.method === 'POST') {
			body = init.body;
			return j({ url: 'https://stripe.test/x' });
		}
		if (u.includes('checkout/sessions'))
			// a repeat buyer = a paid STORE session (Kevin 2026-11-14: only store orders count)
			return j({ data: c.repeat ? [{ payment_status: 'paid', metadata: { kind: 'dvc_print' } }] : [] });
		return j({ data: [] });
	};
	const { onRequestPost } = await import('./lib/dvc-checkout-harness.ts');
	const res = await onRequestPost({
		request: new Request('https://fathersheartbible.pages.dev/dvc-checkout', {
			method: 'POST',
			body: JSON.stringify({
				counts: c.counts,
				email: c.email,
				country: c.country,
				returnPath: c.returnPath,
			}),
		}),
		env: { STRIPE_FHB_SECRET_KEY: 'sk_test' },
	});
	return { status: res.status, json: await res.json(), calls, body };
}

test('store engine parity: every fixed cart sends the byte-identical Stripe request', async () => {
	const got = {};
	for (const c of CARTS) got[c.id] = await run(c);
	if (process.env.STORE_ENGINE_GOLDEN === 'write') {
		fs.writeFileSync(GOLDEN, `${JSON.stringify(got, null, 1)}\n`);
		return;
	}
	const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
	assert.deepEqual(Object.keys(got), Object.keys(want));
	// The sale metadata carries the day the cart was priced (date=YYYY-MM-DD, URL-encoded in the body). That is the
	// one field that legitimately moves, so it is compared as a shape, never as a value (2026-11-14: the golden written
	// 11-13 failed every build after midnight UTC on the date alone).
	const day = (v) => JSON.parse(JSON.stringify(v).replace(/date%3D\d{4}-\d\d-\d\d|date=\d{4}-\d\d-\d\d/g, 'date=<day>'));
	// OPTION C (Kevin 2026-11-16): the ONLY permitted difference is the three new store tags, appended at the end of the
	// form. They are asserted present on every session, then removed, and what is left must equal the golden byte for byte.
	for (const id of Object.keys(want)) {
		const g = structuredClone(got[id]);
		if (g.body) {
			const tags = g.body.match(STORE_TAGS_TAIL);
			assert.ok(tags, `cart ${id}: session carries site + window + family at the end`);
			assert.match(tags[0], /^&metadata%5Bsite%5D=fhb&metadata%5Bwindow%5D=fhb&metadata%5Bfamily%5D=[a-z_+%2B]+$/);
			g.body = g.body.replace(STORE_TAGS_TAIL, '');
		}
		assert.deepEqual(day(g), day(want[id]), `cart ${id} changed`);
	}
});
export const STORE_TAGS_TAIL = /&metadata%5Bsite%5D=[^&]*&metadata%5Bwindow%5D=[^&]*&metadata%5Bfamily%5D=[^&]*$/;

test('store engine parity: the golden covers a session, a refusal and every rule path', () => {
	const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
	const has = (id, s) => want[id].body.includes(s);
	assert.ok(has('bible-us-volume', 'metadata%5Boffer%5D=volume'), 'volume tier');
	assert.ok(has('bible-us-first-order', 'promotion_code%5D=promo_1'), 'US first-order coupon');
	assert.ok(has('mixed-us-first-order', 'book_'), 'book sale metadata');
	assert.equal(want['far-band-bulk-refused'].json.error, 'bulk_quote_required');
	assert.ok(has('intl-gb-mixed-handling', 'txcd_92010001'), 'shipping options = Shipping');
	// STRIPE TAX CODES (Kevin 2026-12-02 "1 impliment 1-5 above"; golden updated 2026-12-02 for line-item tax codes ONLY —
	// mapping txcd_35010410/35010000 back to txcd_99999999 and line-item txcd_92010004 back to 92010001 gives the old golden):
	// Bible lines = Bibles, book lines = Books, the per-copy handling line = Handling Charge.
	assert.ok(has('bible-us-volume', 'tax_code%5D=txcd_35010410'), 'Bible line = Bibles');
	assert.ok(has('book-us', 'tax_code%5D=txcd_35010000'), 'book line = Books');
	assert.ok(has('book-abroad', 'tax_code%5D=txcd_92010004'), 'handling line = Handling Charge');
	for (const id of Object.keys(want))
		assert.ok(!(want[id].body ?? '').includes('txcd_99999999'), `${id}: no General Tangible Goods`);
	assert.equal(want.empty.json.error, 'empty');
});
