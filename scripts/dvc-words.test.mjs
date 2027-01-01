// node --test scripts/dvc-words.test.mjs
// blue / red / purple are shown in their own colour wherever copy describes Divine Voice Color (Kevin 2027-01-01).
import assert from 'node:assert/strict';
import test from 'node:test';
import { dvcText, dvcWords } from '../src/lib/dvc-words.mjs';

const HEX = { '#2563eb': 'blue', '#c8102e': 'red', '#6a3fa0': 'purple' };
const hits = (html) =>
	[...html.matchAll(/<span style="color:(#\w+);[^"]*">(\w+)<\/span>/g)].map(([, hex, w]) => {
		assert.equal(HEX[hex], w.toLowerCase());
		return w;
	});

test('divine-voice wording is coloured', () => {
	for (const [s, want] of [
		["Our Father's words in blue, the Son's in red and the Spirit's in purple.", 'blue red purple'],
		["our Father's words in BLUE, the Son's in RED, the Spirit's in PURPLE", 'BLUE RED PURPLE'],
		[
			"In FHB the Father's words are in blue. The Son's are in red. The Spirit's are in purple.",
			'blue red purple',
		],
		['Here they are blue, because our Father said them.', 'blue'],
		[
			'Our Papa words dey blue, di Pikin words dey red, and di Spirit words dey purple.',
			'blue red purple',
		],
		[
			'Our Papa words for blue. Di Pikin words for red. Di Spirit words for purple',
			'blue red purple',
		],
		['A Three Color Bible: Red Letter, Blue Letter, Purple Letter', 'Red Blue Purple'],
		['A red letter Bible prints the words of Jesus in red.', 'red'],
	])
		assert.equal(hits(dvcText(s)).join(' '), want, s);
});

test('ordinary words and the generic red letter are left alone', () => {
	for (const s of [
		'Volume 3 is the New Testament in Mist Blue. Our Father speaks.',
		'thin blue line bible',
		'For a hundred and twenty-five years, red letters have shown the Son speaking.',
		'Is this a red-letter New Testament? Our Father speaks.',
		'For the Greek, see Blue Letter Bible on what the Father gives.',
		'The cathedral on Red Square. Our Father.',
		'The cover is blue.',
	])
		assert.equal(hits(dvcText(s)).length, 0, s);
});

test('markup is kept, and a word already coloured is not wrapped twice', () => {
	const once = dvcWords('<a href="/in blue">our Father</a> in <em>blue</em>');
	assert.equal(hits(once).length, 1);
	assert.ok(once.startsWith('<a href="/in blue">our Father</a>'));
	assert.equal(dvcWords(once), once);
	assert.equal(dvcText('our Father & <b>'), 'our Father &amp; &lt;b&gt;');
});
