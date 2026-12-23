import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC_HTML_PATH = path.join(ROOT, "public", "index.html");
const ROOT_HTML_PATH = path.join(ROOT, "index.html");
const STORE_JS_PATH = path.join(ROOT, "public", "js", "store.js");
const VIDEOS_DIR = path.join(ROOT, "public", "videos", "ir");

function extractIrIds(storeSource) {
  const match = storeSource.match(/const produtos = \[([\s\S]*?)\n\];\n\nconst grid/);
  assert.ok(match, "store.js deve manter a declaração esperada de produtos");
  const irIds = [];
  const irRegex = /irId\s*:\s*["']([^"']+)["']/g;
  let item;
  while ((item = irRegex.exec(match[1])) !== null) {
    irIds.push(item[1]);
  }
  return irIds;
}

test("todos os 20 produtos IR possuem MP4 recalibrado e poster em public/videos/ir", () => {
  const storeSource = fs.readFileSync(STORE_JS_PATH, "utf8");
  const irIds = extractIrIds(storeSource);
  assert.equal(irIds.length, 20, "catálogo deve possuir exatamente 20 produtos IR");

  const posterPath = path.join(VIDEOS_DIR, "poster.jpg");
  assert.ok(fs.existsSync(posterPath), "poster.jpg dos vídeos recalibrados deve existir");
  assert.ok(fs.statSync(posterPath).size > 10_000, "poster.jpg deve ter conteúdo válido");

  for (const irId of irIds) {
    const mp4Path = path.join(VIDEOS_DIR, `${irId}.mp4`);
    assert.ok(fs.existsSync(mp4Path), `arquivo MP4 ausente para ${irId}`);
    const size = fs.statSync(mp4Path).size;
    assert.ok(size > 500_000, `${irId}.mp4 parece incompleto (${size} bytes)`);
  }
});

test("store.js posiciona botão Escute a transformação acima de Comprar agora e abre modal 9:16 sem marcadores legados", () => {
  const storeSource = fs.readFileSync(STORE_JS_PATH, "utf8");

  assert.match(storeSource, /\/videos\/ir\/\$\{encodeURIComponent\(irId\)\}\.mp4/);
  assert.match(storeSource, /\/videos\/ir\/poster\.jpg/);
  assert.match(storeSource, /tb-card-video-btn/);
  assert.match(storeSource, /<span>Escute a transformação<\/span>/);
  assert.doesNotMatch(storeSource, /<span>Ver vídeo<\/span>/);
  assert.match(storeSource, /tbCardVideoDialog/);
  assert.match(storeSource, /tbCardVideoPlayer/);
  assert.match(storeSource, /tbCardVideoSelect/);
  assert.match(storeSource, /tbVideoPrevBtn/);
  assert.match(storeSource, /tbVideoNextBtn/);
  assert.match(storeSource, /openCardVideoModal/);
  assert.match(storeSource, /loadedmetadata/);

  const priceIdx = storeSource.indexOf("html += priceHtml;");
  const videoBtnIdx = storeSource.indexOf('class="tb-card-video-btn"');
  const buyIdx = storeSource.indexOf('<button class="buy-btn"');
  assert.ok(priceIdx !== -1 && videoBtnIdx !== -1 && buyIdx !== -1, "elementos do rodapé do card devem existir");
  assert.ok(priceIdx < videoBtnIdx && videoBtnIdx < buyIdx, "Escute a transformação deve aparecer entre o preço e o botão Comprar agora");

  assert.doesNotMatch(storeSource, /class="video-btn"|▶ Ver vídeo|<audio preload="none"|tb-card-video-pill/);
});

test("public/index.html e index.html estão sincronizados com estilos do modal e botão acima do checkout", () => {
  const publicHtml = fs.readFileSync(PUBLIC_HTML_PATH, "utf8");
  const rootHtml = fs.readFileSync(ROOT_HTML_PATH, "utf8");

  assert.equal(publicHtml, rootHtml, "public/index.html e index.html devem permanecer idênticos");
  assert.match(publicHtml, /\.tb-card-video-btn/);
  assert.match(publicHtml, /dialog\.tb-video-dialog/);
  assert.match(publicHtml, /tbCardVideoPlayer/);
  assert.doesNotMatch(publicHtml, /\.tb-card-video-pill/);
});
