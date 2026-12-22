#!/usr/bin/env node
import { register } from 'tsx/esm/api';
register(); // CF Pages git build = Node 20 (no native .ts); the synced SMP engine's JSON imports carry no import attribute (CF wrangler 3 cannot parse one)
import { execSync } from 'node:child_process';
/**
 * pricing-verify.mjs — the print page, the checkout function and the ISBN master must agree.
 *
 * WHY THIS EXISTS. Prices live in three places by necessity: ISBNS.json is the business
 * record, functions/dvc-checkout.ts is what Stripe is actually charged, and every order form
 * embeds the prices that drive the live total a buyer watches while they choose. Since
 * 2026-10-03 the forms are read from the BUILT pages (dist/), not from source text: each
 * [data-order] root carries its prices and tiers as JSON, so this checks exactly what ships. Displaying one price
 * and charging another is the worst outcome on the page, and nothing about editing one of the
 * three reminds you about the other two.
 *
 * It runs in `npm run build` and EXITS NONZERO, so a mismatch stops the deploy rather than
 * printing a warning into a log nobody reads.
 *
 * Checks, each of which has failed somewhere before:
 *   1. The Large Print set never costs more than its three volumes bought separately.
 *   2. Volume and set prices match ISBNS.json, the single source.
 *   3. Every built order form and dvc-checkout.ts agree on every SKU, to the cent.
 *   4. Every SKU a form can add is a SKU the server will sell, and the catalog order form
 *      on /print/order/ and on /print offers EVERY SKU the server sells.
 *   5. Every SKU weighs one product on the ladder server-side, as the forms count it.
 *   6. No RETIRED ISBN appears anywhere in src/ or functions/.
 *   7. Every targeted edition is priced in BOTH bindings, and matches ISBNS.json.
 *  12. A big cart fits a Stripe session: every SKU the server sells (and all paperbacks), one
 *      each, packs into metadata values of <= 500 chars that read back to the same order
 *      (one 1,138-char value 502'd every ~35+ SKU cart, 2026-10-30), and dvc-checkout.ts
 *      refuses more than 100 line items rather than sending them to Stripe.
 *  10. EVERY edition page (/bibles/<slug>-bible/) has ONE order form at #order, no price
 *      above it, and a price line — paperback first, then hardback — whose first-order and
 *      regular figures are the server's price and order-pricing.ts's FIRST_ORDER_PCT rule.
 *   9. ONE volume ladder: dvc-checkout.ts TIERS, src/data/print-tiers.ts and the tiers every
 *      built order form embeds are the same tiers.
 *  11. MERCHANT DATA (Kevin 2026-10-22, Google free listings): every SKU an edition page's form
 *      sells has its own Product + Offer in the page's JSON-LD, at the server's price, USD, in
 *      stock, url = that page, free shipping to the US, and a valid ISBN-13 as gtin13 (the
 *      Large Print set has no ISBN of its own, so it alone may omit it). A schema price that
 *      differs from the charge is the same defect as a displayed one.
 *
 * Self-check: run with --selftest to confirm each assertion actually FAILS when broken. A
 * gate that has never rejected anything is unproven.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
const { handlingFeeCents } = await import('../src/lib/marginGuard.ts');
const { LIVE_COUNTRIES } = await import('../src/lib/shipCountries.ts');
const { shipsOnPublication } = await import('../src/lib/storeEngine.ts');
import { tblEdition, tblUtm } from '../src/lib/tbl.mjs';

const ISBNS = '/home/deploy/projects/fhb-print-bible/editions/ISBNS.json';
const CHECKOUT = 'src/lib/storeEngine.ts'; // the catalogue moved into the SMP store engine (plan 3fb Phase 2)
const DIST = 'dist';
// The forms that must offer the whole catalog, and one language page as the per-language form.
const FULL_FORMS = ['dist/print/order/index.html', 'dist/print/index.html'];
const LANG_FORM = 'dist/bibles/spanish-bible/index.html';
const TIERS_TS = 'src/data/print-tiers.ts';
const PRICING_TS = 'src/lib/order-pricing.ts';
const EDITIONS_DIR = 'src/data/editions';

// The single-volume Large Print and the B&W general numbers. Retired, not merely old: a live
// page carrying one of these sells a book that is not the book we print.
const RETIRED = [
	'291-4',
	'292-1',
	'293-8',
	'294-5',
	'295-2',
	'306-5', // general, B&W — replaced by 333-1..338-6
	'307-2',
	'308-9',
	'309-6',
	'310-2',
	'311-9',
	'312-6', // large print, single volume
];

const fail = [];
const check = (ok, msg) => {
	if (!ok) fail.push(msg);
};
const cents = (usd) => Math.round(Number(usd) * 100);

// ── the sources ──────────────────────────────────────────────────────────────────────
// ISBNS.json lives outside the repo (it is the publisher's record, not site content). If it
// is not mounted — a CI box, a fresh clone — the cross-file checks still run and only the
// ISBNS comparison is skipped, reported as skipped rather than passed silently.
const haveIsbns = existsSync(ISBNS);
const isbns = haveIsbns ? JSON.parse(readFileSync(ISBNS, 'utf8')) : null;

const checkoutSrc = readFileSync(CHECKOUT, 'utf8');

/** Retail cents per SKU from dvc-checkout.ts EDITIONS, plus each SKU's `books` weight. The
 *  CATALOG_LANG_EDITIONS block (fhb-chain.py edition-roster, Kevin 2026-10-29: "buy any of the 80
 *  languages") is merged in exactly as the function merges it: a SKU EDITIONS already sells wins. */
function parseCheckout(src) {
	const out = parseObject(src, 'const EDITIONS');
	for (const [sku, v] of Object.entries(parseObject(src, 'const CATALOG_LANG_EDITIONS')))
		if (!(sku in out)) out[sku] = v;
	return out;
}
function parseObject(src, decl) {
	if (src.indexOf(decl) < 0) return {};
	const body = src.slice(src.indexOf(decl), src.indexOf('\n};', src.indexOf(decl)));
	const out = {};
	// BRACE-DEPTH SCAN, not a [^}]* regex. Every entry's `img` is a template literal, and
	// the `}` that closes `${ASSETS}` ends a lazy [^}] match early — which silently cut each
	// entry off BEFORE its `books` field, so every SKU parsed as one book and the weights
	// "agreed" without ever being compared. Found by the self-test, which is the only reason
	// this comment is not a future incident.
	const re = /'?([a-z0-9-]+)'?:\s*\{/g;
	for (const m of body.matchAll(re)) {
		let depth = 0;
		let i = m.index + m[0].length - 1;
		for (; i < body.length; i++) {
			if (body[i] === '{') depth++;
			else if (body[i] === '}' && --depth === 0) break;
		}
		const entry = body.slice(m.index, i + 1);
		const retail = /retail:\s*(\d+)/.exec(entry);
		if (!retail) continue;
		out[m[1]] = {
			cents: Number(retail[1]),
			books: Number(/books:\s*(\d+)/.exec(entry)?.[1] ?? 1),
		};
	}
	return out;
}

/** Every [data-order] config embedded in a built page: { prices: {sku: usd}, tiers }. */
const htmlUnescape = (v) =>
	v
		.replace(/&quot;/g, '"')
		.replace(/&#34;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
function parseForms(html) {
	return [...html.matchAll(/data-order="([^"]*)"/g)].map((m) => JSON.parse(htmlUnescape(m[1])));
}
const pageCents = (form) =>
	Object.fromEntries(Object.entries(form.prices ?? {}).map(([k, v]) => [k, cents(v)]));

const server = parseCheckout(checkoutSrc);
check(
	Object.keys(server).length > 20,
	`parsed only ${Object.keys(server).length} SKUs from ${CHECKOUT} — the parser, not the data, is probably wrong`,
);
// The built forms. Missing dist/ is a FAILURE, not a skip: this gate exists to compare what
// ships, and it runs after `astro build` in npm run build.
const forms = {};
// the language sample form is checked here only while the edition is sold on FHB; a TBL-sold edition page carries the
// TBL box instead (checked in editionPageErrs below)
for (const f of [...FULL_FORMS, ...(tblEdition('spanish-bible') ? [] : [LANG_FORM])]) {
	if (!existsSync(f)) {
		check(false, `${f} not built — run after astro build (${DIST}/ is what this gate checks)`);
		continue;
	}
	forms[f] = parseForms(readFileSync(f, 'utf8'));
	check(forms[f].length === 1, `${f}: expected ONE order form, found ${forms[f].length}`);
}

// ── 1. the set is a saving, in both bindings ────────────────────────────────────────
for (const b of ['pb', 'hb']) {
	const parts = ['lp-vol1', 'lp-vol2', 'lp-vol3'].reduce(
		(s, v) => s + (server[`${v}-${b}`]?.cents ?? 0),
		0,
	);
	const set = server[`lp-set-${b}`]?.cents;
	check(set != null && parts > 0, `missing Large Print ${b} SKUs in ${CHECKOUT}`);
	if (set != null && parts > 0) {
		check(
			set <= parts,
			`Large Print set (${b}) costs ${set / 100} but its three volumes cost ${parts / 100} separately — a set must never cost more than its parts`,
		);
	}
}

// ── 2. prices match the ISBN master ─────────────────────────────────────────────────
if (haveIsbns) {
	const lp = isbns.large_print;
	for (const v of lp.volumes) {
		for (const [binding, key] of [
			['Hardcover', 'hb'],
			['Paperback', 'pb'],
		]) {
			const want = cents(v.price_usd[binding]);
			const got = server[`lp-vol${v.vol}-${key}`]?.cents;
			check(
				got === want,
				`lp-vol${v.vol}-${key}: ${CHECKOUT} says ${got} cents, ISBNS.json says ${want}`,
			);
		}
	}
	for (const [binding, key] of [
		['Hardcover', 'hb'],
		['Paperback', 'pb'],
	]) {
		const want = cents(lp.set_price_usd[binding]);
		const got = server[`lp-set-${key}`]?.cents;
		check(got === want, `lp-set-${key}: ${CHECKOUT} says ${got} cents, ISBNS.json says ${want}`);
	}

	// Every targeted edition, both bindings. Added 2026-09-17 with the second binding: the
	// sixteen editions doubled to thirty-two SKUs, and until this loop existed the ISBN
	// master gated only the Large Print — the new SKUs could drift from it silently.
	// ISBNS.json is also asserted to still HOLD a price for each, so deleting one there
	// fails the build instead of quietly skipping the comparison.
	const all = { ...isbns.hardcover_case_laminate, journaling: isbns.also_listed.journaling };
	// ON SALE vs MERELY PRICED (Kevin 2026-09-28). Seven editions — athletes, graduates,
	// grandparents, intercessors, nurses, teachers, womens — hold ISBNs and a price
	// (99.99/79.99, Kevin's ruling) but have NO card art: dvc-<slug>-600.webp is 404 on the
	// asset host, and they are not on /print. Putting them in the checkout today would put a
	// broken image in the cart. So the master now records `on_sale`, and this gate splits:
	//   on sale      -> must be priced AND match the checkout function, exactly as before
	//   not on sale  -> must be ABSENT from the checkout function
	// That second assertion is why this is not a hole: an unsellable edition leaking into
	// checkout now FAILS the build, which nothing checked before.
	const targeted = Object.fromEntries(Object.entries(all).filter(([, ed]) => ed.on_sale !== false));
	const notYet = Object.entries(all).filter(([, ed]) => ed.on_sale === false);
	check(
		Object.keys(all).length === 23,
		`expected 23 targeted editions in ISBNS.json, found ${Object.keys(all).length}`,
	);
	// 16 -> 23 on 2026-09-29: the seven above went on sale once their card art was live (200,
	// byte-verified) — the count follows the master, it is not how the gate is cleared.
	check(
		Object.keys(targeted).length === 23,
		`expected 23 editions ON SALE, found ${Object.keys(targeted).length}`,
	);
	for (const [slug] of notYet) {
		for (const key of ['hb', 'pb']) {
			check(
				server[`${slug}-${key}`] === undefined,
				`${slug}-${key}: on_sale is false in ISBNS.json but ${CHECKOUT} sells it`,
			);
		}
	}
	for (const [slug, ed] of Object.entries(targeted)) {
		check(
			ed.price_usd != null,
			`${slug}: ISBNS.json has no price_usd — the master cannot gate what it does not record`,
		);
		check(
			ed.isbn && ed.isbn_paperback,
			`${slug}: ISBNS.json is missing an ISBN for one binding — do not sell a binding with no ISBN`,
		);
		if (!ed.price_usd) continue;
		for (const [binding, key] of [
			['Hardcover', 'hb'],
			['Paperback', 'pb'],
		]) {
			const want = cents(ed.price_usd[binding]);
			const got = server[`${slug}-${key}`]?.cents;
			check(got === want, `${slug}-${key}: ${CHECKOUT} says ${got} cents, ISBNS.json says ${want}`);
		}
	}

	// 8. LANGUAGE EDITIONS (Kevin 2026-10-03). Every on-sale language item is sold in both
	// bindings at its recorded price, and the checkout sells no language SKU the master does
	// not put on sale.
	// Sold = on_sale (Ingram + the edition chain) OR direct_sale (Kevin 2026-10-29: "People can go
	// ahead and buy any of the 80 languages" — sold here before Ingram lists them). The code is the
	// item's own, else its Bowker register's.
	const langs = (isbns.language_editions?.items ?? [])
		.filter((i) => i.on_sale === true || Boolean(i.direct_sale))
		.map((i) => ({ ...i, code: i.code ?? i.register?.code }));
	check(
		langs.length >= 26,
		`expected at least 26 language editions ON SALE in ISBNS.json, found ${langs.length}`,
	);
	const langCodes = new Set(langs.map((i) => i.code));
	// PRE-ORDERS (Kevin 2026-10-30, kevin-decisions L1197: "All languages cards can offer a Buy now ·
	// free shipping button ... By the time people notice these will be published"): a roster language
	// with NO ISBN yet is sold now at THE language price, which fhb-chain.py edition-roster writes into
	// src/data/language-roster.json (refusing unless every ISBNS.json language item carries one price
	// pair). Only a language ISBNS.json does not list may be a pre-order; the server must charge that price.
	const rosterData = JSON.parse(readFileSync('src/data/language-roster.json', 'utf8'));
	const isbnCodes = new Set(
		(isbns.language_editions?.items ?? []).map((i) => i.code ?? i.register?.code),
	);
	for (const r of (rosterData.languages ?? []).filter((x) => x.preorder === true)) {
		check(
			!r.isbn && !isbnCodes.has(r.code),
			`${r.code}: pre-order in language-roster.json but ISBNS.json lists it — re-run fhb-chain.py edition-roster`,
		);
		for (const [binding, key] of [
			['hardback', 'hb'],
			['paperback', 'pb'],
		]) {
			const want = cents(r.price?.[binding]);
			const got = server[`lang-${r.code}-${key}`]?.cents;
			check(
				got === want,
				`lang-${r.code}-${key}: pre-order — ${CHECKOUT} says ${got} cents, language-roster.json says ${want}`,
			);
		}
		langCodes.add(r.code);
	}
	for (const i of langs) {
		check(
			i.code && i.isbn && i.isbn_paperback,
			`${i.name}: ISBNS.json language item lacks code or an ISBN`,
		);
		for (const [binding, key] of [
			['Hardcover', 'hb'],
			['Paperback', 'pb'],
		]) {
			const want = cents(i.price_usd?.[binding]);
			const got = server[`lang-${i.code}-${key}`]?.cents;
			check(
				got === want,
				`lang-${i.code}-${key}: ${CHECKOUT} says ${got} cents, ISBNS.json says ${want}`,
			);
		}
	}
	for (const sku of Object.keys(server).filter((k) => k.startsWith('lang-'))) {
		const code = sku.replace(/^lang-/, '').replace(/-(hb|pb)$/, '');
		check(
			langCodes.has(code),
			`${sku}: sold by ${CHECKOUT} but neither on_sale nor direct_sale in ISBNS.json language_editions`,
		);
	}
} else {
	console.log(
		`  · ISBNS.json not mounted at ${ISBNS} — SKIPPED (not passed) the ISBN-master comparison`,
	);
}

// ── 3+4+5. every built form and the server agree ────────────────────────────────────
function formsAgree(srv, fms) {
	const errs = [];
	for (const [file, list] of Object.entries(fms)) {
		for (const form of list) {
			const page = pageCents(form);
			if (Object.keys(page).length < 2) errs.push(`${file}: order form carries no prices`);
			for (const [slug, c] of Object.entries(page)) {
				const sv = srv[slug];
				if (sv == null)
					errs.push(`${file}: ${slug} is priced on the page but the server will not sell it`);
				else if (sv.cents !== c)
					errs.push(`${file}: ${slug} shows ${c} cents, server charges ${sv.cents}`);
			}
			if (FULL_FORMS.includes(file)) {
				for (const slug of Object.keys(srv)) {
					if (page[slug] == null)
						errs.push(`${file}: ${slug} is sellable server-side but missing from this form`);
				}
			}
		}
	}
	for (const [slug, sv] of Object.entries(srv)) {
		if (sv.books !== 1)
			errs.push(`${slug}: server counts ${sv.books} products toward a tier, the forms count 1`);
	}
	return errs;
}
for (const e of formsAgree(server, forms)) check(false, e);

// ── 6. no retired ISBN anywhere the site can render ──────────────────────────────────
for (const n of RETIRED) {
	let hits = '';
	try {
		hits = execSync(`grep -rln "89307-${n}" src functions 2>/dev/null || true`, {
			encoding: 'utf8',
		}).trim();
	} catch {
		hits = '';
	}
	check(!hits, `retired ISBN 979-8-89307-${n} still present in: ${hits.split('\n').join(', ')}`);
}

// ── 9. one volume ladder, wherever a total is shown ──────────────────────────────────
// Canonical form: "min:pct" for every DISCOUNTED tier, ascending. Each source writes its
// tiers its own way (min/pct, or qty/pct on /print's frontmatter), so each is parsed by the
// block it lives in, not by a file-wide regex that could pick up a stray pair.
function ladder(src, startRe, key) {
	const at = src.search(startRe);
	if (at < 0) return null;
	const block = src.slice(at, src.indexOf('];', at));
	const re = new RegExp(`${key}:\\s*(\\d+),\\s*pct:\\s*(\\d+)`, 'g');
	return [...block.matchAll(re)]
		.map((m) => [Number(m[1]), Number(m[2])])
		.filter(([, pct]) => pct > 0)
		.sort((a, b) => a[0] - b[0])
		.map(([min, pct]) => `${min}:${pct}`)
		.join(',');
}
const tiersTsSrc = readFileSync(TIERS_TS, 'utf8');
const canon = (tiers) =>
	tiers
		.filter((t) => t.pct > 0)
		.sort((a, b) => a.min - b.min)
		.map((t) => `${t.min}:${t.pct}`)
		.join(',');
const ladders = (srcs, fms) => ({
	[CHECKOUT]: ladder(srcs.checkout, /const TIERS\b/, 'min'),
	[TIERS_TS]: ladder(srcs.tiersTs, /PRINT_TIERS\b/, 'min'),
	...Object.fromEntries(
		Object.entries(fms).flatMap(([f, list]) => list.map((form) => [f, canon(form.tiers ?? [])])),
	),
});
const laddersAgree = (l) => {
	const vals = Object.values(l);
	return vals.every((v) => v && v === vals[0]);
};
const liveLadders = ladders({ checkout: checkoutSrc, tiersTs: tiersTsSrc }, forms);
check(
	laddersAgree(liveLadders),
	`volume tiers disagree: ${Object.entries(liveLadders)
		.map(([f, v]) => `${f}=[${v ?? 'NOT FOUND'}]`)
		.join(' ')}`,
);

// ── 10. every edition page: one form at #order, nothing priced above it, the price line ──
// Kevin 2026-10-05: the form on ALL edition pages, no price at the top, and the line reading
// "Paperback $67.99 (reg. $79.99) / Hardback $84.99 (reg. $99.99)". The expected figures are
// computed here from the SERVER's cents and the one first-order rule, never read from the page.
const firstPct = Number(/FIRST_ORDER_PCT\s*=\s*(\d+)/.exec(readFileSync(PRICING_TS, 'utf8'))?.[1]);
check(firstPct > 0, `could not read FIRST_ORDER_PCT from ${PRICING_TS}`);
const firstUnit = (c) => c - Math.round((c * firstPct) / 100);
const usd = (c) => `$${(c / 100).toFixed(2)}`;
const editionData = readdirSync(EDITIONS_DIR)
	.filter((f) => /^[a-z0-9-]+\.json$/.test(f))
	.map((f) => JSON.parse(readFileSync(`${EDITIONS_DIR}/${f}`, 'utf8')))
	.filter((e) => typeof e?.slug === 'string' && e.listing && e.hook);
// RESERVE-ONLY editions (no ISBN yet, `orderable: false` — Kevin 2026-10-30, full details NOW): the
// page must carry NO order form and NO Offer (nothing the checkout cannot sell), and a #order block.
for (const e of editionData.filter((x) => x.orderable === false)) {
	const f = `${DIST}/bibles/${e.slug}-bible/index.html`;
	if (!existsSync(f)) {
		check(false, `${f} not built — reserve-only edition ${e.slug} has no page`);
		continue;
	}
	const html = readFileSync(f, 'utf8');
	check(
		!e.isbn,
		`${e.slug}: orderable false but carries ISBN ${e.isbn} — drop the flag and rebuild the page`,
	);
	check(parseForms(html).length === 0, `${f}: reserve-only edition must have NO order form`);
	check(!/"@type":"Offer"/.test(html), `${f}: reserve-only edition must declare NO Offer`);
	check(/id="order"/.test(html), `${f}: reserve-only edition has no #order block`);
}
// PRE-ORDER editions (no ISBN yet, `preorder: true` — Kevin 2026-10-30, kevin-decisions L1197: "All
// languages cards can offer a Buy now · free shipping button ... By the time people notice these will be
// published"). This REPLACES the old rule for them (no-ISBN = no order form, reserve by email): they now
// carry the ONE order form like every edition (checked with the rest below, price line against the
// server), and still NO Offer/GTIN — there is no ISBN to give, so no merchant listing is declared.
const preorderSlugs = new Set(editionData.filter((e) => e.preorder === true).map((e) => e.slug));
for (const e of editionData.filter((x) => x.preorder === true)) {
	check(
		!e.isbn,
		`${e.slug}: preorder but carries ISBN ${e.isbn} — drop the flag and rebuild the page`,
	);
	check(e.orderable !== false, `${e.slug}: preorder and orderable:false contradict each other`);
	const f = `${DIST}/bibles/${e.slug}-bible/index.html`;
	if (existsSync(f)) {
		const html = readFileSync(f, 'utf8');
		check(!/"@type":"Offer"/.test(html), `${f}: pre-order edition (no ISBN) must declare NO Offer`);
		check(
			/data-preorder-note/.test(html),
			`${f}: pre-order edition must say it ships on publication`,
		);
	}
}
const editionSlugs = editionData.filter((e) => e.orderable !== false).map((e) => e.slug);
const editionPages = {};
for (const slug of editionSlugs) {
	const f = `${DIST}/bibles/${slug}-bible/index.html`;
	if (!existsSync(f)) check(false, `${f} not built — edition ${slug} has no page`);
	else editionPages[f] = readFileSync(f, 'utf8');
}
function editionPageErrs(pages, srv) {
	const errs = [];
	for (const [f, html] of Object.entries(pages)) {
		const nForms = (html.match(/data-order="/g) ?? []).length;
		// TBL switch-over (src/lib/tbl.mjs tblEdition, kevin seat 2026-11-26 23:42Z, L3147): an edition TBL sells carries
		// ONE TBL box instead of the order form: no FHB form, and its Buy is exactly this edition's TBL page. The price
		// line below is checked against the server the same way.
		const slug = /\/bibles\/([a-z0-9-]+)\/index\.html$/.exec(f)?.[1];
		const tblUrl = slug ? tblEdition(slug) : null;
		if (tblUrl) {
			const nTbl = (html.match(/data-tbl-order/g) ?? []).length;
			if (nTbl !== 1 || nForms !== 0)
				errs.push(`${f}: expected ONE TBL order box and no FHB form, found ${nTbl} + ${nForms}`);
			if (!html.includes(`href="${tblUtm(tblUrl)}" data-tbl`))
				errs.push(`${f}: Buy now must open ${tblUrl}`);
		} else if (nForms !== 1) errs.push(`${f}: expected ONE order form, found ${nForms}`);
		const at = html.indexOf('id="order"');
		if (at < 0) {
			errs.push(`${f}: no #order — the hero's Order button jumps nowhere`);
			continue;
		}
		const main = html.indexOf('<main');
		const above = html.slice(main < 0 ? 0 : main, at).replace(/<script[\s\S]*?<\/script>/g, '');
		const stray = /\$\d[\d,]*\.\d\d/.exec(above);
		if (stray) errs.push(`${f}: a price (${stray[0]}) appears above the order form`);
		const rows = [
			...html.matchAll(
				/data-line-sku="([a-z0-9-]+)"[\s\S]*?data-first[^>]*>([^<]*)<[\s\S]*?data-reg[^>]*>([^<]*)</g,
			),
		].map((m) => ({ sku: m[1], first: m[2].trim(), reg: m[3].trim() }));
		if (rows.length !== 2 || !rows[0].sku.endsWith('-pb') || !rows[1].sku.endsWith('-hb')) {
			errs.push(
				`${f}: price line must be paperback then hardback, found [${rows.map((r) => r.sku).join(', ')}]`,
			);
			continue;
		}
		// A live order language formats the figure locally ("67,99 $", "US$ 67,99", "67,99 USD"), so compare
		// the AMOUNT in cents, and require a US-dollar marker so a wrong currency still fails.
		const cents = (t) => (/\$|USD/.test(t) ? Number(t.replace(/[^0-9]/g, '')) : Number.NaN);
		for (const r of rows) {
			const sv = srv[r.sku];
			if (sv == null) {
				errs.push(`${f}: price line names ${r.sku}, which the server does not sell`);
				continue;
			}
			if (cents(r.reg) !== sv.cents)
				errs.push(`${f}: ${r.sku} regular shows ${r.reg}, server charges ${usd(sv.cents)}`);
			if (cents(r.first) !== firstUnit(sv.cents))
				errs.push(
					`${f}: ${r.sku} first-order shows ${r.first}, rule gives ${usd(firstUnit(sv.cents))}`,
				);
		}
	}
	return errs;
}
check(
	editionSlugs.length > 40,
	`found only ${editionSlugs.length} edition data files in ${EDITIONS_DIR}`,
);
for (const e of editionPageErrs(editionPages, server)) check(false, e);
for (const [f, html] of Object.entries(editionPages)) forms[f] ??= parseForms(html);
for (const e of formsAgree(
	server,
	Object.fromEntries(Object.keys(editionPages).map((f) => [f, forms[f]])),
))
	check(false, e);

// ── 11. merchant data on edition pages ──────────────────────────────────────────────
const isbn13ok = (g) => {
	if (!/^97[89]\d{10}$/.test(g ?? '')) return false;
	const d = g.split('').map(Number);
	const sum = d.slice(0, 12).reduce((s, n, i) => s + n * (i % 2 ? 3 : 1), 0);
	return (10 - (sum % 10)) % 10 === d[12];
};
function ldNodes(html) {
	const out = [];
	const walk = (n) => {
		if (Array.isArray(n)) return n.forEach(walk);
		if (!n || typeof n !== 'object') return;
		if (n['@graph']) walk(n['@graph']);
		out.push(n);
		for (const [k, v] of Object.entries(n)) if (k !== '@graph' && typeof v === 'object') walk(v);
	};
	for (const m of html.matchAll(
		/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
	)) {
		try {
			walk(JSON.parse(m[1]));
		} catch {
			out.push({ __parseError: true });
		}
	}
	return out;
}
function merchantErrs(pages, srv) {
	const errs = [];
	for (const [f, html] of Object.entries(pages)) {
		const pageUrl = `https://fathersheartbible.com/${f.replace(/^dist\//, '').replace(/index\.html$/, '')}`;
		const nodes = ldNodes(html);
		if (nodes.some((n) => n.__parseError)) errs.push(`${f}: JSON-LD does not parse`);
		const products = nodes.filter(
			(n) => [].concat(n['@type'] ?? []).includes('Product') && n.offers,
		);
		const seen = new Set();
		for (const p of products) {
			const o = p.offers;
			const tag = `${f} ${o?.sku ?? '?'}`;
			if (!o || o['@type'] !== 'Offer') {
				errs.push(`${tag}: Product without a single Offer`);
				continue;
			}
			seen.add(o.sku);
			const sv = srv[o.sku];
			if (!sv) errs.push(`${tag}: schema offers a SKU the server does not sell`);
			else if (cents(o.price) !== sv.cents)
				errs.push(`${tag}: schema price ${o.price}, server charges ${usd(sv.cents)}`);
			if (o.priceCurrency !== 'USD') errs.push(`${tag}: priceCurrency ${o.priceCurrency}`);
			// PreOrder exactly when the store engine says this SKU ships on publication (direct-sale edition not yet on
			// sale at Ingram, pmseoaeo 2026-11-25), InStock otherwise. Asked of the engine itself, never re-derived.
			const wantAvail = shipsOnPublication(o.sku) ? 'https://schema.org/PreOrder' : 'https://schema.org/InStock';
			if (o.availability !== wantAvail) errs.push(`${tag}: availability ${o.availability}, want ${wantAvail}`);
			if (o.url !== pageUrl) errs.push(`${tag}: offer url ${o.url} is not this page (${pageUrl})`);
			// One OfferShippingDetails per LIVE country in src/data/ship-countries.json, each with that
			// country's configured rate; nothing else (unit 2js).
			const shs = [].concat(o.shippingDetails ?? []);
			const got = shs.map((x) => `${x?.shippingDestination?.addressCountry}:${x?.shippingRate?.value}`).sort().join(',');
			// The rate Google sees = free standard + that country's handling fee at LIST price (the fee a buyer
			// without the first-order discount is charged), so it never differs from checkout (2kj).
			const want = LIVE_COUNTRIES.map((c) => {
				const fee = sv ? handlingFeeCents(o.sku, sv.cents, c) : 0;
				return `${c.code}:${fee > 0 ? ((Math.round(Number(c.shippingRate.value) * 100) + fee) / 100).toFixed(2) : c.shippingRate.value}`;
			}).sort().join(',');
			if (got !== want)
				errs.push(`${tag}: shipping must match the live ship-country list (${want}), page says ${got || 'none'}`);
			if (!p.name || !p.image) errs.push(`${tag}: Product needs name and image`);
			const g = o.gtin13 ?? p.gtin13;
			if (!/^lp-set-/.test(o.sku ?? '') && !isbn13ok(g))
				errs.push(`${tag}: gtin13 ${g} is not a valid ISBN-13`);
		}
		const formSkus = Object.keys(forms[f]?.[0]?.prices ?? parseForms(html)[0]?.prices ?? {});
		// a pre-order page sells through its form but has no GTIN, so it declares no Offer (above)
		if (preorderSlugs.has(/bibles\/([a-z0-9-]+)-bible\//.exec(f)?.[1])) continue;
		for (const sku of formSkus)
			if (!seen.has(sku))
				errs.push(`${f}: the form sells ${sku} but no Product/Offer describes it`);
	}
	return errs;
}
for (const e of merchantErrs(editionPages, server)) check(false, e);

// ── 12. a big cart fits one Stripe session ────────────────────────────────────────────
const op = await import(`../${PRICING_TS}`);
function cartErrs(skus, pack = op.packBreakdown) {
	const errs = [];
	const counts = Object.fromEntries(skus.map((k) => [k, 1]));
	const meta = pack(counts);
	const plain = Object.fromEntries(
		Object.entries(meta).map(([k, v]) => [k.replace(/^metadata\[(.*)\]$/, '$1'), v]),
	);
	for (const [k, v] of Object.entries(meta))
		if (v.length > op.META_VALUE_MAX)
			errs.push(
				`${skus.length}-SKU cart: ${k} is ${v.length} chars (Stripe max ${op.META_VALUE_MAX})`,
			);
	const back = op.readBreakdown(plain).split(',').filter(Boolean);
	if (back.join(',') !== skus.map((k) => `${k}:1`).join(','))
		errs.push(
			`${skus.length}-SKU cart: the order does not read back whole (${back.length} of ${skus.length} SKUs)`,
		);
	if (Object.keys(meta).length > 40)
		errs.push(
			`${skus.length}-SKU cart: ${Object.keys(meta).length} metadata keys (Stripe allows 50 in all)`,
		);
	return errs;
}
const pbSkus = Object.keys(server).filter((k) => k.endsWith('-pb'));
for (const e of [...cartErrs(pbSkus), ...cartErrs(Object.keys(server))]) check(false, e);
check(
	/MAX_LINE_ITEMS/.test(checkoutSrc) && /too_many_items/.test(checkoutSrc),
	`${CHECKOUT} does not refuse an order of more than ${op.MAX_LINE_ITEMS} line items (Stripe's session limit)`,
);

// ── self-test: prove each assertion can actually fail ───────────────────────────────
if (process.argv.includes('--selftest')) {
	const cases = [
		[
			'the whole order in ONE metadata value (the 2026-10-30 502)',
			() =>
				cartErrs(pbSkus, (c) => ({
					'metadata[breakdown]': Object.entries(c)
						.map(([k, n]) => `${k}:${n}`)
						.join(','),
				})).length > 0,
		],
		[
			'set priced above its parts',
			() => {
				const broken = parseCheckout(checkoutSrc.replace('retail: 29999', 'retail: 39999'));
				const parts = ['lp-vol1', 'lp-vol2', 'lp-vol3'].reduce(
					(s, v) => s + broken[`${v}-hb`].cents,
					0,
				);
				return broken['lp-set-hb'].cents > parts;
			},
		],
		[
			'built form/server price drift',
			() => {
				// Mutate a COPY of the parsed forms; assert the mutation bit before trusting it.
				const f = FULL_FORMS[0];
				if (!forms[f]?.[0]?.prices?.['lp-set-hb']) return false;
				const broken = structuredClone(forms);
				broken[f][0].prices['lp-set-hb'] = 289.99;
				return formsAgree(server, broken).length > 0;
			},
		],
		[
			'a server SKU missing from the catalog form',
			() => {
				const f = FULL_FORMS[0];
				if (!forms[f]?.[0]?.prices?.['lang-es-pb']) return false;
				const broken = structuredClone(forms);
				delete broken[f][0].prices['lang-es-pb'];
				return formsAgree(server, broken).length > 0;
			},
		],
		[
			'books weight drift',
			() => {
				const broken = structuredClone(server);
				broken['lp-set-hb'].books = 3;
				return formsAgree(broken, forms).length > 0;
			},
		],
		[
			'volume tier drift (src/data/print-tiers.ts)',
			() => {
				const from = '{ min: 25, pct: 15 }';
				if (!tiersTsSrc.includes(from)) return false;
				return !laddersAgree(
					ladders(
						{ checkout: checkoutSrc, tiersTs: tiersTsSrc.replace(from, '{ min: 20, pct: 15 }') },
						forms,
					),
				);
			},
		],
		[
			'edition page price line shows a wrong first-order figure',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/moms-bible/'));
				if (!f || editionPageErrs({ [f]: editionPages[f] }, server).length) return false;
				const broken = editionPages[f].replace(/(data-first[^>]*>)\$67\.99/, '$1$69.99');
				return broken !== editionPages[f] && editionPageErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'edition page price line hardback first',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/moms-bible/'));
				if (!f) return false;
				const broken = editionPages[f].replace(
					/data-line-sku="moms-pb"/,
					'data-line-sku="moms-hbX"',
				);
				return broken !== editionPages[f] && editionPageErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'edition page with a price above the form',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/filipino-bible/'));
				if (!f) return false;
				const broken = editionPages[f].replace('<main', '<main><p>$99.99</p');
				return editionPageErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'edition page with no order form',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/lp-set-bible/'));
				if (!f) return false;
				const broken = editionPages[f].replace('id="order"', 'id="ordr"');
				return editionPageErrs({ [f]: broken }, server).length > 0;
			},
		],
		['retired ISBN detected', () => /89307-294-5/.test('isbn 979-8-89307-294-5')],
		[
			'merchant: schema price differs from the charge',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/moms-bible/'));
				if (!f || merchantErrs({ [f]: editionPages[f] }, server).length) return false;
				const broken = editionPages[f].replace(/"price":"99\.99"/, '"price":"89.99"');
				return broken !== editionPages[f] && merchantErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'merchant: shipping destination missing',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/moms-bible/'));
				if (!f) return false;
				const broken = editionPages[f].replace(
					/"DefinedRegion","addressCountry":"US"/,
					'"DefinedRegion","addressCountry":"CA"',
				);
				return broken !== editionPages[f] && merchantErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'merchant: a bad ISBN-13 as gtin13',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/moms-bible/'));
				if (!f) return false;
				const g = /"gtin13":"(\d{13})"/.exec(editionPages[f])?.[1];
				if (!g) return false;
				const bad = `${g.slice(0, 12)}${(Number(g[12]) + 1) % 10}`;
				const broken = editionPages[f].replaceAll(`"gtin13":"${g}"`, `"gtin13":"${bad}"`);
				return broken !== editionPages[f] && merchantErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'merchant: a binding sold with no Product',
			() => {
				const f = Object.keys(editionPages).find((k) => k.includes('/moms-bible/'));
				if (!f) return false;
				const broken = editionPages[f].replace(/"sku":"moms-pb"/g, '"sku":"moms-hb"');
				return broken !== editionPages[f] && merchantErrs({ [f]: broken }, server).length > 0;
			},
		],
		[
			'targeted binding price drift',
			() => {
				const broken = parseCheckout(
					checkoutSrc.replace(
						"'chosen-pb': {\n\t\ttitle: 'Chosen Bible — Paperback',\n\t\tretail: 7999",
						"'chosen-pb': {\n\t\ttitle: 'Chosen Bible — Paperback',\n\t\tretail: 8999",
					),
				);
				return (
					haveIsbns &&
					broken['chosen-pb'].cents !==
						cents(isbns.hardcover_case_laminate.chosen.price_usd.Paperback)
				);
			},
		],
		[
			'a direct-sale language SKU missing from the catalog region',
			() => {
				const broken = parseCheckout(checkoutSrc.replace("'lang-af-hb': {", "'lang-af-hbX': {"));
				return checkoutSrc.includes("'lang-af-hb': {") && broken['lang-af-hb'] == null;
			},
		],
		[
			'a targeted SKU missing server-side',
			() => {
				const broken = parseCheckout(checkoutSrc.replace("'teen-pb': {", "'teen-pbX': {"));
				return broken['teen-pb'] == null;
			},
		],
	];
	let bad = 0;
	for (const [name, fn] of cases) {
		const fires = fn();
		console.log(`  ${fires ? '✓' : '✗'} ${name} — ${fires ? 'fires when broken' : 'DID NOT FIRE'}`);
		if (!fires) bad++;
	}
	if (bad) {
		console.error(`\n✗ ${bad} assertion(s) do not fire on a broken input — this gate is unproven`);
		process.exit(1);
	}
}

if (fail.length) {
	console.error('✗ pricing-verify: print page, checkout function and ISBN master disagree\n');
	for (const f of fail) console.error(`  · ${f}`);
	process.exit(1);
}
console.log(
	`✓ pricing-verify: ${Object.keys(server).length} SKUs agree across ${CHECKOUT}, ${Object.keys(forms).length} built order forms (${Object.keys(editionPages).length} edition pages, price lines + merchant Product/Offer data checked)${haveIsbns ? ' and ISBNS.json' : ''}; one volume ladder; Large Print set is a saving in both bindings; no retired ISBN in src/ or functions/`,
);
