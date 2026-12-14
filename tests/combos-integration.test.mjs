import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const storeJsPath = path.join(rootDir, 'public', 'js', 'store.js');
const indexHtmlPath = path.join(rootDir, 'index.html');
const publicHtmlPath = path.join(rootDir, 'public', 'index.html');

test('combos prontos removidos do store.js e da home', () => {
  const storeJs = fs.readFileSync(storeJsPath, 'utf-8');
  const html = fs.readFileSync(publicHtmlPath, 'utf-8');

  assert.doesNotMatch(storeJs, /const\s+combos\s*=\s*\[/);
  assert.doesNotMatch(storeJs, /function\s+renderCombos\b/);
  assert.doesNotMatch(storeJs, /combo-bf-/);
  assert.doesNotMatch(html, /id="combos-vitrine"|id="combos-grid"/);
});

test('home substitui combos pela vitrine interativa Monte Seu Kit Oferta de Natal 40% OFF até 25/12/2026', () => {
  const html = fs.readFileSync(indexHtmlPath, 'utf-8');
  const storeJs = fs.readFileSync(storeJsPath, 'utf-8');

  assert.match(html, /id="kit-vitrine"/);
  assert.match(html, /id="tbKitProgress"/);
  assert.match(html, /id="tbKitQuickFillBtn"/);
  assert.match(html, /data-tier="2"/);
  assert.match(html, /data-tier="3"/);
  assert.match(html, /data-tier="4"/);
  assert.match(html, /40% OFF/);
  assert.match(html, /OFERTA DE NATAL[\s\S]*POR TEMPO LIMITADO[\s\S]*25\/12\/2026/i);
  assert.match(storeJs, /#kit-vitrine|kit-vitrine/);
});
