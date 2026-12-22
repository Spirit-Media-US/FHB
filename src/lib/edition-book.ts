// BUILD-CHECK: searched "edition book schema jsonld" (bin/tool-inventory.py 2026-12-17) + grep of FHB src/ for
//   bookEdition / offerFor -> only [slug].astro (inline) and books/[slug].astro (non-Bible books, own offer shape).
// NEAREST: src/pages/bibles/[slug].astro's inline Book/Offer code — this file IS that code, moved verbatim.
// NOT-REUSED-BECAUSE: it is page-local frontmatter, not importable by bibles/index.astro; extracting it is the reuse
//   (a second hand-typed copy in the hub is the defect this prevents). Site source, not a tool.
// APPROVED-BY: pmseoaeo seo-daily 2026-12-17 FHB unit, brief to pmbuilder ("extract a shared helper (e.g. in
//   src/lib/) if needed so both pages use the same function").
//
// The edition Book node's facts, ONE place. /bibles/<slug>-bible/ ([slug].astro) builds its Book/Product
// JSON-LD from these functions, and the /bibles/ hub (bibles/index.astro) types each ItemList entry as a
// Book from the SAME functions, so the hub can never state a name, ISBN, language, offer or feature the
// edition page does not. Moved here verbatim from [slug].astro; that page's output is unchanged.
import isbnList from '../data/isbn-list.json';
import { langSlug, orderableLanguages } from '../data/language-editions';
import { catalogRows } from '../data/print-catalog';
import { bcp47 } from './bibles-hreflang.mjs';
import { FHB_ORG_ID } from './fhb-org';
import { shippingDetailsFor } from './marginGuard';
import { merchantReturnPolicy } from './merchantReturnPolicy';
import { shipsOnPublication } from './storeEngine';

/** The edition-data fields these helpers read (src/data/editions/*.json). */
export type EditionBookInput = {
	slug: string;
	name: string;
	title: string;
	isbn?: string;
	kind?: string;
	lang?: string;
	orderable?: boolean;
	preorder?: boolean;
	seo?: { native?: boolean };
	listing: { features: string[] };
};

/** Names + inLanguage for the edition's Book node. */
export function editionSchemaNames(ed: EditionBookInput) {
	const isLang = ed.kind === 'language';
	// `title` is the long JSON-LD name ("Father's Heart Bible — Dad's Bible"); `name` is the h1.
	// Tolerate a data file that set them equal rather than emitting a Book whose name and
	// alternateName are the same string.
	const englishSchemaName = ed.title === ed.name ? `Father’s Heart Bible — ${ed.name}` : ed.title;
	// 2jw: a language edition whose metadata is native (seo.native, from build_language_pages.py
	// --native-meta) names itself by its own edition title in structured data; the English long title
	// stays as an alternateName so the entity still resolves. html lang is NOT changed — the body is English.
	const nativeMeta = isLang && ed.seo?.native === true && !!ed.lang;
	const schemaName = nativeMeta ? ed.name : englishSchemaName;
	// BCP-47 casing for schema.org inLanguage (zh-hans -> zh-Hans); en for non-language editions.
	const inLang = ed.lang ? bcp47(ed.lang) : 'en';
	/** The value the Book node's inLanguage carries. */
	const inLanguage = nativeMeta ? inLang : (ed.lang ?? 'en');
	return { englishSchemaName, nativeMeta, schemaName, inLang, inLanguage };
}

/** The catalog row(s) this edition's order form sells. */
export function editionOrder(ed: EditionBookInput) {
	const isLang = ed.kind === 'language';
	const langEd = isLang ? orderableLanguages.find((l) => langSlug(l) === ed.slug) : undefined;
	const orderIds = langEd
		? [`lang-${langEd.code}`]
		: ed.slug === 'fathers-heart'
			? catalogRows.filter((r) => r.category === 'general').map((r) => r.id)
			: [ed.slug];
	// No ISBN yet = nothing the checkout can sell: an empty order set, by declaration, not by accident.
	const reserveOnly = ed.orderable === false;
	const orderRows = reserveOnly ? [] : catalogRows.filter((r) => orderIds.includes(r.id));
	return { langEd, orderIds, reserveOnly, orderRows };
}

// ONE PRODUCT PER BINDING, for Google's free merchant listings (Kevin 2026-10-22, master plan W5).
// Each binding is its own book with its own ISBN and price, so each gets its own Product +
// Offer: the price is the catalog row's (the same row this page's order form sells and
// pricing-verify checks against dvc-checkout.ts), the GTIN is that binding's ISBN from
// src/data/isbn-list.json (generated from the ISBN master), and the offer points at THIS page,
// where the buyer orders it. Shipping: free, United States only — what /print says and what the
// checkout collects (allowed_countries US). NO return policy is declared: the site's only
// wording is "reach out and we'll make it right", which states no window or method, and a
// policy is never invented to fill a schema field.
type IsbnPair = { hb?: string; pb?: string; colour?: string };
const il = isbnList as unknown as Record<string, IsbnPair | IsbnPair[]>;
const isbnPairs: IsbnPair[] = [
	'general',
	'audience',
	'journaling',
	'largePrint',
	'languages',
].flatMap((k) => {
	const v = il[k];
	return Array.isArray(v) ? v : v ? [v] : [];
});
const pairFor = (ed: EditionBookInput, rowId: string): IsbnPair | undefined => {
	const colour = /^general-[a-z]+-([a-z]+)$/.exec(rowId)?.[1];
	if (colour)
		return ((il.general as IsbnPair[]) ?? []).find((p) => p.colour?.toLowerCase() === colour);
	return ed.isbn ? isbnPairs.find((p) => p.hb === ed.isbn || p.pb === ed.isbn) : undefined;
};
/** This edition's own two ISBNs, for Product details (Kevin 2026-11-14: "edition title at the top with both ISBNs"). */
export const editionIsbnPair = (ed: EditionBookInput): IsbnPair | undefined =>
	ed.isbn ? isbnPairs.find((p) => p.hb === ed.isbn || p.pb === ed.isbn) : undefined;
export const BIND = {
	hb: { label: 'Hardcover', format: 'https://schema.org/Hardcover' },
	pb: { label: 'Paperback', format: 'https://schema.org/Paperback' },
} as const;
/** A pre-order (no ISBN yet) sells through the form but declares no Product/Offer: no GTIN to give. */
export const editionIsPreorder = (ed: EditionBookInput) => ed.preorder === true && !ed.isbn;

export type EditionVariant = {
	sku: string;
	binding: 'hb' | 'pb';
	price: number;
	isbn: string | undefined;
	title: string;
};
/** One variant per binding of every catalog row the edition sells (none for a pre-order). */
export function editionVariants(
	ed: EditionBookInput,
	orderRows: { id: string; title: string; hb: number; pb: number }[],
	schemaName: string,
): EditionVariant[] {
	return (editionIsPreorder(ed) ? [] : orderRows).flatMap((r) => {
		const pair = pairFor(ed, r.id);
		return (['hb', 'pb'] as const).map((b) => ({
			sku: `${r.id}-${b}`,
			binding: b,
			price: b === 'hb' ? r.hb : r.pb,
			isbn: pair?.[b],
			title: orderRows.length > 1 ? r.title : schemaName,
		}));
	});
}
/** The Offer for one binding; `url` is the edition page, where the buyer orders it. */
export const editionOfferFor = (v: EditionVariant, url: string) => ({
	'@type': 'Offer',
	price: v.price.toFixed(2),
	priceCurrency: 'USD',
	// PreOrder for a direct-sale edition not yet on sale at Ingram (its Stripe line says "ships on publication"), so
	// product snippets never read it as in stock (pmseoaeo 2026-11-25). Same source as the checkout: shipsOnPublication.
	availability: shipsOnPublication(v.sku)
		? 'https://schema.org/PreOrder'
		: 'https://schema.org/InStock',
	itemCondition: 'https://schema.org/NewCondition',
	url,
	sku: v.sku,
	hasMerchantReturnPolicy: merchantReturnPolicy,
	...(v.isbn ? { gtin13: v.isbn.replace(/-/g, '') } : {}),
	// FHB sells its own Bibles (Kevin 2026-11-08): the seller is Father's Heart Bible itself.
	seller: {
		'@type': 'Organization',
		'@id': FHB_ORG_ID,
		name: "Father's Heart Bible",
		url: 'https://fathersheartbible.com/',
	},
	// One OfferShippingDetails per live country, from src/data/ship-countries.json (unit 2js).
	// US today: free, 2–3 + 5–7 business days = /print's "7–10 days" promise (PM ruling 2026-10-27).
	shippingDetails: shippingDetailsFor({ slug: v.sku, listUsd: v.price }),
});
/** The page's own Book node is the binding its ISBN names (hardback for every edition today). */
export const editionMainVariant = (ed: EditionBookInput, variants: EditionVariant[]) =>
	variants.find((v) => v.isbn && v.isbn === ed.isbn) ?? variants[0];

// AEO lever 2 (pmseoaeo 2026-12-15, aeo-state/fhb-best-personal-bible-20261215.md): name the edition and state the
// two checkable features as additionalProperty. The study-note count is emitted only when this edition's OWN
// listing.features states it (Large Print counts its notes differently), never typed for every edition.
export function editionBookFacts(ed: EditionBookInput) {
	const studyNoteFeature = ed.listing.features.find((f) => /^[\d,]+ study notes\b/.test(f));
	const bookEdition = ed.slug === 'fathers-heart' ? 'General edition' : ed.name;
	const additionalProperty = [
		{
			'@type': 'PropertyValue',
			name: 'Divine Voice Color',
			value: "our Father's words in blue, the Son's in red, the Spirit's in purple",
		},
		...(studyNoteFeature
			? [
					{
						'@type': 'PropertyValue',
						name: 'Study notes',
						value: studyNoteFeature.match(/^[\d,]+/)?.[0].replace(/,/g, ''),
						description: studyNoteFeature,
					},
				]
			: []),
	];
	return { bookEdition, additionalProperty };
}

/** The edition's Book node as the /bibles/ hub lists it: the same facts its own page emits, joined by @id.
 *  Its Offer is the edition page's Offer WITHOUT shippingDetails: one OfferShippingDetails per live country runs
 *  ~92 KB per offer, which x every edition made the hub ~10 MB. It stays on the edition page (the offer's url),
 *  where the buyer orders and merchant listings read it. hasMerchantReturnPolicy stays (every paid Offer carries
 *  it: scripts/merchant-return-policy.test.mjs). */
export function editionListBook(ed: EditionBookInput) {
	const url = `https://fathersheartbible.com/bibles/${ed.slug}-bible/`;
	const { schemaName, inLanguage } = editionSchemaNames(ed);
	const { orderRows } = editionOrder(ed);
	const mainVariant = editionMainVariant(ed, editionVariants(ed, orderRows, schemaName));
	const { bookEdition, additionalProperty } = editionBookFacts(ed);
	const listOffer = (v: EditionVariant) => {
		const { shippingDetails: _shipping, ...offer } = editionOfferFor(v, url);
		return offer;
	};
	return {
		'@type': 'Book',
		'@id': `${url}#book`,
		name: schemaName,
		url,
		inLanguage,
		bookEdition,
		...(ed.isbn ? { isbn: ed.isbn } : {}),
		...(mainVariant ? { offers: listOffer(mainVariant) } : {}),
		additionalProperty,
	};
}
