import cartCoreUsd from '../../../public/js/cart-core-usd.js';

const USD_CAKTO_IDS_BY_IR = Object.freeze({
  'sadowsky-metroline': { caktoProductId: '5c0d2c65-b984-4e77-b83b-a84ce4dfcba0', memberAreaId: '5ce9889d-2ef4-4256-b7fd-a0a371cef073' },
  'fender-american-elite-2018': { caktoProductId: 'b40408db-8303-4d6e-9ee6-e80d71b4d217', memberAreaId: 'c6a0cb60-d41b-49e1-b45e-da2cbfb23472' },
  'gl-l2500': { caktoProductId: '7f118758-bedd-4f6f-b545-02a624ffa263', memberAreaId: 'acd3fa6c-438d-40de-8e8f-b6e0fa3dde46' },
  'bass-mods': { caktoProductId: 'aac42e6f-a5d5-45c6-ae18-37429f189c6a', memberAreaId: 'c44430f5-a1ce-4d92-9111-76dbf1872e17' },
  'fender-ultra-2': { caktoProductId: '010727e5-8bf3-4000-8c0a-f32683663955', memberAreaId: 'a39c22c7-3a1d-48cb-a0b9-bea7ee0aec05' },
  'kubicki-ex-factor': { caktoProductId: 'de63e2a0-030e-4c91-b998-5c0f58a0eb73', memberAreaId: '79927ccd-38cf-4672-81bb-28ae91be509a' },
  'music-man': { caktoProductId: '78a5f7bf-1391-4785-ab77-8f7bd0686873', memberAreaId: '52263124-89ed-4620-8e4c-2a47d7bd1bd6' },
  'lakland-ss44-75': { caktoProductId: '50f8aabc-c972-4268-afac-6466c588407d', memberAreaId: '1a326825-42fe-4a9e-8c7a-ade743266209' },
  'mtd-kingston-zx': { caktoProductId: '11030da2-7e45-4d58-bfae-b4aa5047af52', memberAreaId: '864644af-c5b9-4ff4-8e54-9cbfc3a68822' },
  'sadowsky-m5': { caktoProductId: '95bc021e-69c5-4dd0-baa9-3dc0e9c89a8f', memberAreaId: '12cbbbbb-ae37-4342-95a1-8b4163e562d4' },
  'sadowsky-nyc': { caktoProductId: '6d903508-1d81-427e-8bf1-74257d2d994b', memberAreaId: '842fa47d-1cbc-4922-934a-f4c57e7fbf92' },
  'trb-jp2': { caktoProductId: 'ea18f7f2-347e-4b87-8eb1-6855cfad27d2', memberAreaId: '9263c279-2271-4270-9a5c-b8bae5cd0aaa' },
  'fender-1978': { caktoProductId: 'e75d3436-b99d-4c07-b28f-db83319f1050', memberAreaId: '94f7252c-bc95-44f7-a959-a6ca289c087c' },
  'fodera-elite-dlx': { caktoProductId: 'c5795afe-ac94-4c6a-a12e-44bb366cd0d8', memberAreaId: '8524076f-b369-4aaf-bae1-c777b20dc6b9' },
  'ken-smith': { caktoProductId: '5d8a6c54-7033-44c6-b0e3-6bebe7175ce8', memberAreaId: 'f24a4922-61c0-4644-ba3f-893ee5a9b485' },
  'warwick-corvette': { caktoProductId: '3dac6a68-cb10-49bf-be59-92861ab7e68e', memberAreaId: 'e7268a21-b4b2-45f9-bcc9-7f90c75f0d36' },
  'fodera': { caktoProductId: 'f05f5e58-1125-4fdc-b8a3-8c9efa0626dd', memberAreaId: '8b382fe6-3981-47ac-908e-e88e7e50c939' },
  'swing': { caktoProductId: 'df5fbeb1-9694-4453-8c0e-5baf343a74b4', memberAreaId: 'b82967ba-04fe-4dde-97b0-96d44dccf861' },
  'mtd': { caktoProductId: 'cb263a74-70ee-47e9-ac1b-c574357d399d', memberAreaId: 'ced67224-ba4a-4cb4-a169-2d9ab5114907' },
  'mayones': { caktoProductId: '121b0a24-4174-4975-8ac8-7a0e04cf2d76', memberAreaId: '87ccdab0-cc56-4643-802b-ea87e3eb4a7f' }
});

export const USD_IR_CATALOG_BY_ID = Object.freeze(
  Object.fromEntries(
    cartCoreUsd.IR_CATALOG_ITEMS_USD.map((item) => [
      item.irId,
      Object.freeze({ ...item, ...USD_CAKTO_IDS_BY_IR[item.irId] })
    ])
  )
);

const IR_ID_BY_LABEL = new Map();
for (const item of Object.values(USD_IR_CATALOG_BY_ID)) {
  const shortLabel = item.nome.replace(/\s+IR$/i, '').trim().toLowerCase();
  IR_ID_BY_LABEL.set(shortLabel, item.irId);
  IR_ID_BY_LABEL.set(item.nome.trim().toLowerCase(), item.irId);
  IR_ID_BY_LABEL.set(item.irId.trim().toLowerCase(), item.irId);
  // Allow matching without "Jazz" suffix if needed
  IR_ID_BY_LABEL.set(shortLabel.replace(/\s+jazz$/i, ''), item.irId);
}

export const CAKTO_USD_CART_PARENT_PRODUCT_ID = '391bf065-3453-4510-ba03-7668a9a5030f';

export function getUsdCartParentProductId() {
  const fromEnv = process.env.CAKTO_USD_CART_PARENT_PRODUCT_ID;
  return fromEnv && String(fromEnv).trim() ? String(fromEnv).trim() : CAKTO_USD_CART_PARENT_PRODUCT_ID;
}

export function resolveUsdServerCartQuote(rawIrIds) {
  if (!Array.isArray(rawIrIds) || rawIrIds.length === 0) {
    throw new Error('Cart is empty');
  }
  for (const id of rawIrIds) {
    if (typeof id !== 'string' || !Object.hasOwn(USD_IR_CATALOG_BY_ID, id)) {
      throw new Error(`Invalid cart item: ${String(id)}`);
    }
  }
  const quote = cartCoreUsd.calculateUsdCartPricing(rawIrIds);
  return {
    ...quote,
    priceCents: Math.round(quote.finalTotal * 100)
  };
}

export function resolveUsdIrIdsFromOfferName(offerName) {
  if (typeof offerName !== 'string' || !offerName.includes(':')) return [];
  if (!/custom\s+bundle/i.test(offerName)) return [];
  const rawList = offerName.slice(offerName.indexOf(':') + 1).trim();
  if (!rawList) return [];

  const resolved = new Set();
  for (const part of rawList.split('+')) {
    const key = part.trim().replace(/\s+ir$/i, '').toLowerCase();
    const irId = IR_ID_BY_LABEL.get(key);
    if (irId) resolved.add(irId);
  }
  return [...resolved].sort();
}

export function resolveUsdMemberAreasForIrIds(irIds) {
  const seen = new Set();
  const resolved = [];
  for (const irId of irIds || []) {
    const entry = USD_IR_CATALOG_BY_ID[irId];
    if (!entry || seen.has(entry.memberAreaId)) continue;
    seen.add(entry.memberAreaId);
    resolved.push({ irId, nome: entry.nome, memberAreaId: entry.memberAreaId });
  }
  return resolved;
}
