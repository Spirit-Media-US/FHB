// The words blue / red / purple, each shown in its own colour, wherever copy describes Divine Voice™ Color
// (Kevin 2027-01-01: "look for every use of the words blue, red, purple in relation to DVC"). One copy of the rule:
// call dvcWords() on HTML, dvcText() on plain text, both with set:html. Never for meta, alt or JSON-LD.
//
// Coloured: a colour word that says how a divine voice is printed ("our Father's words in blue", "The Son's are in
// red.", "the whole of it is BLUE"), and the product's three-letter line ("Red Letter · Blue Letter · Purple Letter").
// Left alone: "Mist Blue", "thin blue line", Blue Letter Bible, Red Square, and the generic "red letter(s) / red letter Bible".
// The caller's whole paragraph is the context, so three one-colour sentences in a row all match.
// SCREEN palette: the same values as VoiceChips.astro and /read.
const VOICE = { blue: '#2563eb', red: '#c8102e', purple: '#6a3fa0' };
const WORD = /(?<![\p{L}\p{N}-])(blue|red|purple)(?![\p{L}\p{N}])/giu;
const LETTER_LINE = /red letter\W+blue letter\W+purple letter/gi;
const DIVINE = /Divine Voice|Father|Papa|\bSon\b|\bSpirit\b|\bJesus\b|\b(?:His|He|Him)\b/;
const PRINTED = /(?:\b(?:in|is|are|dey)|\bwords for)\s+$/i;

/**
 * @param {string} html
 * @param {{ size?: string, plate?: boolean, weight?: string }} [opts] Blue is under AA (4.5:1) on the tan (#ece1d2) and pink (#fbe7f0)
 *   grounds. There pass size '19px' (19px bold = WCAG large text, 3:1) or, in small type, plate (the white ground VoiceChips uses).
 *   weight 'inherit' is for headings: a second weight is a second font file, and with font-display:optional it can miss.
 */
export function dvcWords(html, { size, plate, weight } = {}) {
	// Tags are blanked, not removed, so every index in `text` is the same index in `html`.
	const text = html.replace(/<[^>]*>/g, (t) => ' '.repeat(t.length));
	const lines = [...text.matchAll(LETTER_LINE)].map((m) => [m.index, m.index + m[0].length]);
	const divine = DIVINE.test(text);
	const extra = `${size ? `font-size:${size};` : ''}${plate ? 'background:#fff;border-radius:3px;padding:0 0.25em;' : ''}`;
	let out = '';
	let last = 0;
	for (const m of text.matchAll(WORD)) {
		const [w] = m;
		const end = m.index + w.length;
		const before = text.slice(0, m.index);
		const caps = w === w.toUpperCase();
		const letter = /^[\s-]+letters?\b/i.test(text.slice(end));
		const hit = letter
			? lines.some(([a, b]) => m.index >= a && end <= b) ||
				/^purple$/i.test(w) ||
				/\bOur $/.test(before)
			: divine && (caps || PRINTED.test(before));
		if (!hit || /color:\s*#[0-9a-f]+;?[^<>]*>$/i.test(html.slice(0, m.index))) continue;
		out += `${html.slice(last, m.index)}<span style="color:${VOICE[w.toLowerCase()]};font-weight:${weight ?? (caps ? 800 : 700)};${extra}">${w}</span>`;
		last = end;
	}
	return out + html.slice(last);
}

/** Plain text in, safe HTML out. */
export const dvcText = (text, opts) =>
	dvcWords(text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), opts);
