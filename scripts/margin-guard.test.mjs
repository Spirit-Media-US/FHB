// node --test scripts/margin-guard.test.mjs   (unit 2jz)
// Margin floor, now the BACKSTOP behind the sized International handling fee (2kj): a discount that
// would push net per copy under the floor even with the fee is dropped, never the sale.
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the synced SMP engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import test from 'node:test';
import assert from 'node:assert/strict';
const raw = (await import('../src/data/ship-countries.json')).default;
const { MIN_NET_USD, MIN_NET_FAR_USD, marginCheck, netPerItemUsd, volumesFor } = await import('../src/lib/marginGuard.ts');

// Pending countries are never read by checkout, so the pure guard is exercised on ALL rows.
const ROWS = [...raw.live, ...raw.pending];
const row = (c) => ROWS.find((r) => r.code === c);
const pb = [{ slug: 'moms-pb', retail: 7999 }];
const hc = [{ slug: 'moms-hb', retail: 9999 }];

test('data: the ten measured countries carry the measured landed USD', () => {
	const want = { GB: [41.91, 37.01], AU: [39.71, 36.32], CA: [47.37, 39.3], ES: [56.38, 47.25], DE: [59.53, 50.2], MX: [62.46, 52.93], IN: [73.34, 63.17], NG: [73.34, 63.17], PH: [73.34, 63.17], AE: [73.34, 63.17] };
	for (const [c, [h, p]] of Object.entries(want)) {
		const l = row(c).landed_cost_usd;
		assert.deepEqual([l.hc, l.pb, l.basis], [h, p, 'MEASURED'], c);
	}
});
test('data: every pending country has landed cost; unmeasured = its zone max', () => {
	const zmax = {};
	for (const r of raw.pending) if (r.landed_cost_usd.basis === 'MEASURED') { const z = (zmax[r.zone] ??= { hc: 0, pb: 0 }); z.hc = Math.max(z.hc, r.landed_cost_usd.hc); z.pb = Math.max(z.pb, r.landed_cost_usd.pb); }
	for (const r of raw.pending) {
		assert.ok(r.landed_cost_usd, r.code);
		if (r.landed_cost_usd.basis === 'ZONE_MAX') assert.deepEqual({ hc: r.landed_cost_usd.hc, pb: r.landed_cost_usd.pb }, zmax[r.zone], r.code);
	}
	assert.deepEqual(raw.landedCost.zoneMax, zmax);
});
test('net formula: price - (4.4% + $0.30) - landed', () => {
	// IN: the direct far-band row PH had until 2026-12-03 (PH is now the Buyandship forwarder route, its own net formula)
	assert.ok(Math.abs(netPerItemUsd('moms-pb', 7999, row('IN')) - (79.99 - (79.99 * 0.044 + 0.3) - 63.17)) < 1e-9);
	assert.equal(volumesFor('lp-set-pb'), 3);
	assert.equal(volumesFor('moms-pb'), 1);
});
test('far-zone paperback with WELCOME15 now KEEPS the discount: the handling fee carries the floor', () => {
	assert.equal(marginCheck(pb, 15, 'PH', ROWS).ok, true);
	assert.equal(marginCheck(pb, 0, 'PH', ROWS).ok, true);
	// the backstop still bites: a floor the fee cannot reach (explicit override) refuses
	assert.equal(marginCheck(pb, 15, 'PH', ROWS, 1000).ok, false);
	assert.match(marginCheck(pb, 15, 'PH', ROWS, 1000).reason, /even with handling/);
});
test('UK hardcover with WELCOME15 keeps it', () => {
	assert.equal(marginCheck(hc, 15, 'GB', ROWS).ok, true);
});
test('US behaviour unchanged: always ok, any discount', () => {
	for (const pct of [10, 15, 30]) assert.equal(marginCheck(pb, pct, 'US').ok, true);
	assert.equal(marginCheck(pb, 15, 'us', ROWS).ok, true);
});
test('failure path: unknown / cost-less destination fails closed (no discount), never throws', () => {
	assert.equal(marginCheck(pb, 15, 'ZZ', ROWS).ok, false);
	assert.equal(marginCheck(pb, 15, 'GB', [{ code: 'GB' }]).ok, false);
});
test('volume tiers are sized too; a set counts three volumes', () => {
	// IN: direct far band (PH is a forwarder route since 2026-12-03)
	for (const pct of [10, 20, 30]) assert.equal(marginCheck(pb, pct, 'IN', ROWS).ok, true, `${pct}%`);
	assert.equal(marginCheck([{ slug: 'lp-set-pb', retail: 24999 }], 15, 'GB', ROWS).ok, true);
	assert.equal(marginCheck([{ slug: 'lp-set-pb', retail: 24999 }], 30, 'IN', ROWS).ok, true); // 3 x $63.17 landed, covered by the fee
});
test('floor constants', () => { assert.equal(MIN_NET_USD, 20); assert.equal(MIN_NET_FAR_USD, 10); });

// ---- handler: US WELCOME15 still applied, end to end with Stripe mocked ----
test('dvc-checkout US first order still gets WELCOME15 (unchanged)', async () => {
	let body = '';
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		const j = (o) => new Response(JSON.stringify(o), { status: 200 });
		if (u.includes('promotion_codes')) return j({ data: [{ id: 'promo_1', coupon: { valid: true, percent_off: 15 } }] });
		if (u.includes('checkout/sessions') && init?.method === 'POST') { body = init.body; return j({ url: 'https://stripe.test/x' }); }
		return j({ data: [] });
	};
	const { onRequestPost } = await import('./lib/dvc-checkout-harness.ts');
	const mk = (country) => onRequestPost({ request: new Request('https://x.test/dvc-checkout', { method: 'POST', body: JSON.stringify({ counts: { 'moms-pb': 1 }, email: 'a@b.co', country }) }), env: { STRIPE_FHB_SECRET_KEY: 'sk_test' } });
	const r = await mk('US');
	assert.equal((await r.json()).url, 'https://stripe.test/x');
	assert.match(decodeURIComponent(body), /discounts\[0\]\[promotion_code\]=promo_1/);
	assert.match(decodeURIComponent(body), /adaptive_pricing\[enabled\]=true/); // 3A, unit 2kd
	assert.match(decodeURIComponent(body), /shipping_options\[1\]\[shipping_rate_data\]\[display_name\]=Expedited delivery/); // US Expedited (Kevin 2026-11-14 '1A')
	const { SHIP_CODES } = await import('../src/lib/shipCountries.ts');
	// IN: a live direct far-band country (PH moved to the Buyandship forwarder route 2026-12-03, where no 15% applies)
	if (!SHIP_CODES.includes('IN')) {
		const r2 = await mk('IN'); // pending country: refused outright, never reaches Stripe
		assert.equal(r2.status, 400);
	} else {
		body = '';
		await mk('IN'); // live far-band country: WELCOME15 is offered here too (1A), taken off the unit price
		assert.doesNotMatch(decodeURIComponent(body), /discounts\[0\]/);
		assert.match(decodeURIComponent(body), /unit_amount\]=6799/);
	}
});

test('floor $20 (Kevin 1A): WELCOME15 is kept everywhere; the fee, not a dropped discount, carries the floor', () => {
	const hb = [{ slug: 'moms-hb', retail: 9999 }], pbk = [{ slug: 'moms-pb', retail: 7999 }];
	for (const c of ['GB', 'AU', 'CA', 'DE', 'ES', 'MX', 'IN', 'PH', 'NG', 'AE']) { assert.equal(marginCheck(hb, 15, c, ROWS).ok, true, `${c} hc`); assert.equal(marginCheck(pbk, 15, c, ROWS).ok, true, `${c} pb`); }
});
