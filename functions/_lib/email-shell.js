// THE email shell (Kevin L5677 2026-12-24: "Why do we need to redesign it over and over for each application?"): one design
// for every brand, only the logo changes. ./email-shell.json is a copy of the MASTER
// /home/deploy/claude-config/templates/email-shell/email-shell.json (SMP scripts/sync-email-shell.mjs copies it here;
// scripts/email-shell.test.mjs refuses a copy that differs). Same master as SMP src/lib/emailShell.ts, community
// src/lib/email-shell.ts and bin/email_shell.py.
import SHELL from './email-shell.json' with { type: 'json' };

const esc = (s) =>
	String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');

/** The shell's top for a brand: its logo centred (and its name as text when it has one), the hairline under it. */
export function emailHead(brand) {
	const b = SHELL.brands[brand];
	if (!b) throw new Error(`email shell: unknown brand ${brand}`);
	const text = b.logo_text ? SHELL.logo_text_block.replaceAll('{logo_text}', esc(b.logo_text)) : '';
	return (
		SHELL.head +
		SHELL.header_row
			.replaceAll('{hairline}', SHELL.hairline)
			.replaceAll('{logo_url}', b.logo_url)
			.replaceAll('{logo_alt}', esc(b.logo_alt))
			.replaceAll('{logo_width}', String(b.logo_width))
			.replaceAll('{logo_text_block}', text) +
		SHELL.head_end
	);
}

/** An email's own words (HTML paragraphs) inside the shell; plain links get the standard accent, buttons keep theirs. */
export function wrapHtml(inner, brand) {
	const body = String(inner).replace(/<a\b([^>]*)>/gi, (tag, attrs) => {
		const m = /\sstyle\s*=\s*"([^"]*)"/i.exec(attrs);
		if (m && /(^|;)\s*(color|background)\s*:/i.test(m[1])) return tag;
		const add = `color:${SHELL.accent}`;
		return m
			? tag.replace(m[0], ` style="${m[1].replace(/;?\s*$/, ';')}${add}"`)
			: `<a${attrs} style="${add}">`;
	});
	return `${emailHead(brand)}${body}${SHELL.close}`;
}
