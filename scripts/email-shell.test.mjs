// node --test scripts/email-shell.test.mjs — THE one email shell (Kevin L5677): FHB's copy is the master, renders the
// same head as the master's Python renderer, and wrapping keeps the words.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { emailHead, wrapHtml } from '../functions/_lib/email-shell.js';

const MASTER = '/home/deploy/claude-config/templates/email-shell/email-shell.json';
const PY = '/home/deploy/bin/email_shell.py';

test('FHB copy is byte for byte the master', { skip: !fs.existsSync(MASTER) }, () => {
	assert.equal(fs.readFileSync(new URL('../functions/_lib/email-shell.json', import.meta.url), 'utf8'), fs.readFileSync(MASTER, 'utf8'));
});
test('the fhb head equals the master renderer (bin/email_shell.py)', { skip: !fs.existsSync(PY) }, () => {
	for (const b of ['fhb', 'smp', 'tbl', 'charities']) {
		const py = execFileSync('python3', ['-c', `import sys; sys.path.insert(0, '/home/deploy/bin'); import email_shell; print(email_shell.head('${b}'), end='')`], { encoding: 'utf8' });
		assert.equal(emailHead(b), py, b);
	}
});
test('wrapping keeps every word, the unsubscribe link and the FHB name; an unknown brand throws', () => {
	const inner = '<p>Dear Ana,</p><p>Thank you.</p><p style="font-size:12px">You can <a href="https://x.example/u">unsubscribe</a>.</p>';
	const h = wrapHtml(inner, 'fhb');
	const words = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
	assert.equal(words(h), `Father's Heart Bible™ ${words(inner)}`);
	assert.ok(h.includes('href="https://x.example/u"'));
	assert.throws(() => emailHead('nobrand'));
});
