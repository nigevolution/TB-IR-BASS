import cartCore from '../../../public/js/cart-core.js';

const CAKTO_PRODUCT_IDS_BY_IR = Object.freeze({
  'fender-ultra-2': { caktoProductId: '0762a0ef-3b16-491e-bc63-0ddee85e54ab', memberAreaId: '0c617f73-0af3-476c-97a1-7d07e2f9027d' },
  'sadowsky-metroline': { caktoProductId: '367a0031-9a8a-4bd7-9894-be9bf12571b0', memberAreaId: 'fea580a0-9c08-4719-a51a-7f269fdfcb51' },
  'trb-jp2': { caktoProductId: 'cd5f1d93-c9b2-4495-a8d1-a1929956a9a2', memberAreaId: 'f62966c3-1de2-4829-a4ba-78418f6efe26' },
  'sadowsky-m5': { caktoProductId: '39bfb814-db8a-4344-a3e1-4d99838a0c82', memberAreaId: 'c684d5ad-2efc-4b17-9261-acf270aa4f52' },
  'bass-mods': { caktoProductId: 'ed51ca68-842b-4554-bcba-36e8df9a8cfc', memberAreaId: 'ae33689f-0afd-4f37-9e85-f6e19a56127e' },
  'mtd': { caktoProductId: '9d5f5048-e64d-47c0-8f15-26bf6d1b9c5f', memberAreaId: '4b4f5cef-b361-4bb8-a101-5ac91d347d91' },
  'music-man': { caktoProductId: 'd70a8a00-ac96-4360-ba90-71cbdbc4a938', memberAreaId: 'bf071e2f-b81a-4e3f-b6f3-e812fe5df56b' },
  'fodera': { caktoProductId: 'edbc95d7-e12c-4a75-80d5-d00dae589adc', memberAreaId: '5e910044-ad31-4c58-8710-400e79b2219c' },
  'fender-1978': { caktoProductId: 'a063ce89-b969-42c7-9609-a6a172c93086', memberAreaId: 'b63e693d-4a8e-4648-8c98-af2ddc181895' },
  'gl-l2500': { caktoProductId: 'acb9b4f8-5472-4650-8e47-54eeeefdd281', memberAreaId: 'c367cecc-eac0-44dc-87a7-2a8e6b7505a9' },
  'kubicki-ex-factor': { caktoProductId: '85272d44-5206-4547-86d9-0f51bab713d3', memberAreaId: 'dbcb3e41-1f46-46ae-8f24-3d94774b5007' },
  'fender-american-elite-2018': { caktoProductId: 'a0d1ac02-d122-4bcc-8d1e-3c8836f854b7', memberAreaId: 'c93287fb-4681-4d40-9470-0c6f68ea7687' },
  'fodera-elite-dlx': { caktoProductId: '00e3931c-bbad-4fc6-97df-9d3273cc90b8', memberAreaId: 'afc1a1fa-5033-4024-a956-a2b1a4dfa081' },
  'mtd-kingston-zx': { caktoProductId: '1ad425b2-435e-41db-b354-4f187d165c33', memberAreaId: '48448152-cd91-4aa7-b1f1-942379627a8d' },
  'lakland-ss44-75': { caktoProductId: 'c477a6ed-1450-4af4-a0b9-46efaebc5faf', memberAreaId: 'c1e4ec0d-d3a6-46ca-978e-5ccd9762177e' },
  'sadowsky-nyc': { caktoProductId: '2b4285e3-1fd5-44d0-befd-a65697509b95', memberAreaId: 'eaaa02b6-078e-455d-a6dc-485b6efe04ca' },
  'swing': { caktoProductId: '13bcb538-d840-4962-9b68-bcb651c62a2c', memberAreaId: 'b111b252-8598-4fd1-9b30-88649441e535' },
  'mayones': { caktoProductId: '7efd571b-5dc2-459d-a919-6e33f4b83889', memberAreaId: 'c483a5ee-4f98-4e48-bbac-6f0b664aa005' },
  'warwick-corvette': { caktoProductId: '63ad9dea-8c02-4aa4-9b39-68b468293542', memberAreaId: '7dd6860e-e7ce-4714-b8e5-27aff9d65167' },
  'ken-smith': { caktoProductId: 'a2f4810c-a43d-4215-b32a-b77fb747b9ae', memberAreaId: 'a1529847-083c-428a-9161-ff1cc278702d' }
});

export const IR_CATALOG_BY_ID = Object.freeze(
  Object.fromEntries(
    cartCore.IR_CATALOG_ITEMS.map((item) => [
      item.irId,
      Object.freeze({
        ...item,
        ...CAKTO_PRODUCT_IDS_BY_IR[item.irId]
      })
    ])
  )
);

const ALL_IR_IDS = Object.freeze(Object.keys(IR_CATALOG_BY_ID));

const IR_ID_BY_LABEL = new Map();
for (const item of Object.values(IR_CATALOG_BY_ID)) {
  const shortLabel = item.nome.replace(/\s+IR$/i, '').trim().toLowerCase();
  IR_ID_BY_LABEL.set(shortLabel, item.irId);
  IR_ID_BY_LABEL.set(item.nome.trim().toLowerCase(), item.irId);
  IR_ID_BY_LABEL.set(item.irId.trim().toLowerCase(), item.irId);
}

export const CAKTO_CART_PARENT_PRODUCT_ID = 'c20b2029-6be6-4449-bfb5-132290161ab8';

export function getCartParentProductId() {
  const fromEnv = process.env.CAKTO_CART_PARENT_PRODUCT_ID;
  return fromEnv && String(fromEnv).trim() ? String(fromEnv).trim() : CAKTO_CART_PARENT_PRODUCT_ID;
}

export const STATIC_CAKTO_PRODUCT_TO_IR_IDS = Object.freeze({
  ...Object.fromEntries(ALL_IR_IDS.map((irId) => [IR_CATALOG_BY_ID[irId].caktoProductId, Object.freeze([irId])])),
  // 4 Combos Black Friday
  '712d427f-dffc-4013-99a6-5b12b53aaa54': Object.freeze(['fender-ultra-2', 'sadowsky-metroline']),
  'd97ba6ab-ef32-4044-92b1-529ab019e733': Object.freeze(['ken-smith', 'music-man', 'trb-jp2']),
  '52febf44-17f1-49a4-ac5f-baeb2c3cc25a': Object.freeze(['fodera', 'mayones', 'mtd']),
  '1ca97487-9829-4b86-b097-63f14e8b5826': Object.freeze(['bass-mods', 'sadowsky-m5', 'swing']),
  // Combos legados e Pacote Completo
  '8790144a-6c7f-4b21-9bb3-a62f04856fba': Object.freeze(['fender-ultra-2', 'swing']),
  'ebf69e08-f719-4cf1-8ad9-079d5d76d03b': Object.freeze(['bass-mods', 'fender-ultra-2']),
  '3ec65f91-8a61-4976-9a8b-5c637553fb5a': Object.freeze(['fodera', 'mayones']),
  '790749e8-b3df-47cc-8268-fdba20431f5a': Object.freeze(['mtd', 'warwick-corvette']),
  '41d8ae16-695d-4a74-9d99-421a317c4016': Object.freeze(['ken-smith', 'trb-jp2']),
  '83ce69f9-b359-4722-932c-0687ca040663': Object.freeze(['sadowsky-m5', 'sadowsky-metroline']),
  '31eb07e7-f75c-47b2-b8ce-988d7f381792': Object.freeze(['fender-ultra-2', 'mtd']),
  '941da23f-2d18-4bc7-bb42-79e769cb88e2': Object.freeze(['music-man', 'trb-jp2']),
  '95df0c3c-8a3a-4ecb-b891-ba5cb83a936a': Object.freeze(['fender-ultra-2', 'trb-jp2']),
  '290283a1-54c9-403b-b58c-1bbe89c0b5db': Object.freeze(['fender-ultra-2', 'sadowsky-metroline']),
  '6247d55e-8a6f-4cbd-9a34-02dd2c5d6085': Object.freeze(['fodera-elite-dlx', 'swing']),
  '008e2d74-8f8d-456f-93cc-add06435279a': ALL_IR_IDS
});

/**
 * Validates all supplied IR IDs strictly and delegates pricing to shared core rules.
 */
export function resolveServerCartQuote(rawIrIds, options = {}) {
  if (!Array.isArray(rawIrIds) || rawIrIds.length === 0) {
    throw new Error('Carrinho vazio');
  }
  for (const id of rawIrIds) {
    if (typeof id !== 'string' || !Object.hasOwn(IR_CATALOG_BY_ID, id)) {
      throw new Error(`Item inválido no carrinho: ${String(id)}`);
    }
  }
  const quote = cartCore.calculateCartPricing(rawIrIds, options);
  return {
    ...quote,
    priceCents: Math.round(quote.finalTotal * 100)
  };
}

export function resolveStaticIrIdsForProduct(caktoProductId) {
  if (!caktoProductId || typeof caktoProductId !== 'string') return [];
  const list = STATIC_CAKTO_PRODUCT_TO_IR_IDS[caktoProductId];
  return list ? [...list] : [];
}

/**
 * Parses dynamic offer names generated by buildDynamicOfferMetadata as DB fallback.
 */
export function resolveIrIdsFromOfferName(offerName) {
  if (typeof offerName !== 'string' || !offerName.includes(':')) return [];
  if (!/kit\s+personalizado/i.test(offerName)) return [];
  const colonIdx = offerName.indexOf(':');
  const rawList = offerName.slice(colonIdx + 1).trim();
  if (!rawList) return [];

  const resolved = new Set();
  for (const part of rawList.split('+')) {
    const key = part.trim().replace(/\s+ir$/i, '').toLowerCase();
    const irId = IR_ID_BY_LABEL.get(key);
    if (irId) {
      resolved.add(irId);
    }
  }
  return [...resolved].sort();
}

export function resolveMemberAreasForIrIds(irIds, memberMapOverride = null) {
  const seen = new Set();
  const resolved = [];
  for (const irId of irIds || []) {
    const entry = IR_CATALOG_BY_ID[irId];
    if (!entry) continue;
    const areaId = (memberMapOverride && memberMapOverride[irId]) || entry.memberAreaId;
    if (areaId && !seen.has(areaId)) {
      seen.add(areaId);
      resolved.push({ irId, nome: entry.nome, memberAreaId: areaId });
    }
  }
  return resolved;
}
