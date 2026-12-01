import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const publicDir = path.join(root, 'public');
const storePath = path.join(publicDir, 'js', 'store.js');
const source = fs.readFileSync(storePath, 'utf8');
const prefixEnd = source.indexOf('const grid =');
if (prefixEnd < 0) throw new Error('Não foi possível localizar o catálogo em store.js');

const sandbox = {};
vm.runInNewContext(
  `${source.slice(0, prefixEnd)}\nthis.__produtos = produtos; this.__precos = precosCakto;`,
  sandbox
);
const produtos = Array.from(sandbox.__produtos || []).filter(p => p && p.irId);
const precos = sandbox.__precos || {};

const images = {
  'bass-mods':'/assets/instruments/studio-v2/bass-mods.jpg',
  'fender-1978':'/assets/instruments/studio-v2/fender-1978.jpg',
  'fender-ultra-2':'/assets/instruments/studio-v2/fender-ultra-2.jpg',
  'music-man':'/assets/instruments/studio-v2/music-man.jpg',
  'gl-l2500':'/assets/instruments/studio-v2/gl-l2500.jpg',
  'sadowsky-m5':'/assets/instruments/studio-v2/sadowsky-m5.jpg',
  'sadowsky-metroline':'/assets/instruments/studio-v2/sadowsky-metroline.jpg',
  'lakland-ss44-75':'/assets/instruments/studio-v2/lakland-ss44-75.jpg',
  'sadowsky-nyc':'/assets/instruments/studio-v2/sadowsky-nyc.jpg',
  'fodera':'/assets/instruments/studio-v2/fodera.jpg',
  'swing':'/assets/instruments/studio-v2/swing.jpg',
  'trb-jp2':'/assets/instruments/studio-v2/trb-jp2.jpg',
  'mayones':'/assets/instruments/studio-v2/mayones.jpg',
  'mtd':'/assets/instruments/studio-v2/mtd.jpg',
  'warwick-corvette':'/assets/instruments/studio-v2/warwick-corvette.jpg',
  'ken-smith':'/assets/instruments/studio-v2/ken-smith.jpg',
  'kubicki-ex-factor':'/assets/instruments/studio-v2/kubicki-ex-factor.jpg',
  'fender-american-elite-2018':'/assets/instruments/studio-v2/fender-american-elite-2018.jpg',
  'fodera-elite-dlx':'/assets/instruments/studio-v2/fodera-elite-dlx.jpg',
  'mtd-kingston-zx':'/assets/instruments/studio-v2/mtd-kingston-zx.jpg'
};

const canonicalBase = 'https://tbbassir.com.br';

const xmlEscape = str => String(str ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;');

const top5Map = {
  'fender-ultra-2': 'Mais Vendido #1',
  'sadowsky-metroline': 'Mais Vendido #2',
  'trb-jp2': 'Mais Vendido #3',
  'sadowsky-m5': 'Mais Vendido #4',
  'bass-mods': 'Mais Vendido #5'
};

const itemsXml = produtos.map(p => {
  const priceNum = Number(precos[p.nome] ?? p.preco).toFixed(2);
  const imgPath = images[p.irId] || '/logo.png';
  const customLabel = top5Map[p.irId] ? `\n      <g:custom_label_0>${top5Map[p.irId]}</g:custom_label_0>` : '';
  const desc = `${p.desc} Impulse Response (IR) para contrabaixo e baixo em WAV 24-bit, AM4Data (Tank-B) e NAM de alta definição. Compatível com Tank-B (M-Vave), Cuvave Baby Bass, Mooer GE150 / GE200 / GE250 / GE300, Hotone Ampero, Zoom B6, Boss GT-1000 / GT-1000CORE / GX-100 e simuladores com IR Loader.`;
  const title = `${p.nome} para Baixo - IR Tank-B e Cuvave`;

  return `    <item>
      <g:id>${xmlEscape(p.irId)}</g:id>
      <g:title>${xmlEscape(title)}</g:title>
      <g:description>${xmlEscape(desc)}</g:description>
      <g:link>${canonicalBase}/ir/${xmlEscape(p.irId)}/</g:link>
      <g:image_link>${canonicalBase}${xmlEscape(imgPath)}</g:image_link>
      <g:condition>new</g:condition>
      <g:availability>in_stock</g:availability>
      <g:price>${priceNum} BRL</g:price>
      <g:brand>TB-BASS IR</g:brand>
      <g:google_product_category>Media &gt; Audio &gt; Sound Effects</g:google_product_category>${customLabel}
      <g:shipping>
        <g:country>BR</g:country>
        <g:service>Download Digital Imediato</g:service>
        <g:price>0.00 BRL</g:price>
      </g:shipping>
    </item>`;
}).join('\n');

const feedXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>TB-BASS IR</title>
    <link>${canonicalBase}</link>
    <description>Catálogo de Impulse Responses (IR) e simulações para contrabaixo em WAV 24-bit</description>
${itemsXml}
  </channel>
</rss>
`;

const outputPath = path.join(publicDir, 'google-shopping-feed.xml');
fs.writeFileSync(outputPath, feedXml, 'utf8');
console.log(`Feed do Google Shopping gerado com sucesso em: ${outputPath}`);
