import fs from 'fs';

const CLIENT_ID = 'sWwTp5YDTnhvfYLnEAJhmknUZk7lwvlMulO0VnGm';
const CLIENT_SECRET = 'DpY6U7hcsNyhWOnQ1mmEEwhk65QofpzUs0g9iFGACGIOQrxLUMoyCR4HmgsPZKbsrWGgXzxccOSLxyT6c6KS5P64p76kWoanTG2cTzhTGPQ2yqEV06W5RSKPc38QUwhO';

async function getToken() {
  const res = await fetch('https://api.cakto.com.br/public_api/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET })
  });
  if (!res.ok) throw new Error(`Token error: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.access_token;
}

async function api(endpoint, method = 'GET', body = null, token) {
  const opts = {
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    }
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`https://api.cakto.com.br/public_api/${endpoint}`, opts);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`API ${method} ${endpoint} failed (${res.status}): ${errText}`);
  }
  return await res.json();
}

async function run() {
  console.log('1. Obtendo token da API Cakto...');
  const token = await getToken();
  console.log('Token obtido com sucesso!');

  const nome = 'Combo Fodera + Swing Guitars';
  const preco = 124.60; // 178 - 30% (53.40) = 124.60

  console.log(`2. Criando produto: ${nome} por R$ ${preco.toFixed(2)}...`);
  const prodRes = await api('products/', 'POST', {
    name: nome,
    description: 'Arquivos digitais: IR (WAV 24-bit 44.1/48kHz), AM4Data (Tank-B) e NAM. Contém: Fodera IR e Swing Guitars Jazz Deluxe IR.',
    price: preco.toFixed(2),
    currency: 'BRL',
    type: 'unique',
    status: 'active',
    salesPage: 'https://tbbassir.com.br',
    paymentMethods: ['pix', 'credit_card', 'picpay', 'applepay', 'googlepay', 'pagaleve', 'multi_card', 'card_pix'],
    contentDeliveries: ['cakto']
  }, token);

  const prodId = prodRes.id;
  const shortId = prodRes.short_id;
  const defaultOfferId = prodRes.offers[0].id;
  const checkoutId = prodRes.offers[0].checkout;

  console.log(`Produto criado com sucesso!`);
  console.log(`ID: ${prodId}`);
  console.log(`Short ID: ${shortId}`);
  console.log(`Offer ID: ${defaultOfferId}`);
  console.log(`Checkout ID: ${checkoutId}`);

  // Configurar checkout com template limpo e profissional
  console.log('3. Baixando template de checkout...');
  const templateCheckout = await api('products/ebf69e08-f719-4cf1-8ad9-079d5d76d03b/checkouts/797265/', 'GET', null, token);
  const config = JSON.parse(JSON.stringify(templateCheckout.config));

  const items = [
    'TB-BASS IR — Combo Fodera + Swing Guitars (30% OFF)',
    'Simulação Fodera Custom IR (Pacote Completo)',
    'Simulação Swing Guitars Jazz Deluxe IR (Pacote Completo)',
    'Formatos Inclusos: IR (.WAV 24-bit 44.1/48kHz), AM4Data (Tank-B) e NAM',
    'Aviso Legal: Arquivos digitais para uso pessoal em pedaleiras e plugins. Envio imediato no e-mail.',
    'Acesso imediato no e-mail cadastrado + Suporte pós-venda TB-BASS'
  ];

  const updateComponents = (rows) => {
    for (const row of rows || []) {
      for (const col of row.columns || []) {
        for (const comp of col.components || []) {
          if (comp.type === 'header') {
            comp.attributes.titleText = `${nome} — TB-BASS IR`;
            comp.attributes.subtitleText = `Fodera Custom + Swing Guitars Jazz Deluxe. Conteúdo Digital: IR (.WAV), AM4Data (Tank-B) e NAM. Envio imediato.`;
            if (typeof comp.attributes.productImage === 'object' && comp.attributes.productImage !== null) {
              comp.attributes.productImage = comp.attributes.productImage.preview || '';
            }
          }
          if (comp.type === 'list') {
            comp.attributes.items = items.map((it, idx) => ({
              id: `combo-fs-item-${idx}`,
              text: it
            }));
            comp.attributes.title = 'O que você recebe & Aviso Legal';
          }
        }
      }
    }
  };

  if (config.mobile && config.mobile.rows) updateComponents(config.mobile.rows);
  if (config.desktop && config.desktop.rows) updateComponents(config.desktop.rows);

  console.log('4. Atualizando checkout do produto...');
  await api(`products/${prodId}/checkouts/${checkoutId}/`, 'PUT', {
    name: 'Checkout Combo Fodera + Swing',
    config: config,
    default: true,
    offers: [defaultOfferId]
  }, token);

  const checkoutUrl = `https://pay.cakto.com.br/${shortId}`;
  const directOfferUrl = `https://pay.cakto.com.br/${defaultOfferId}`;
  const checkoutDetailedUrl = `https://pay.cakto.com.br/checkout/${defaultOfferId}_${checkoutId}`;

  console.log('\n=== RESULTADO ===');
  console.log(`Checkout URL: ${checkoutUrl}`);
  console.log(`Direct Offer URL: ${directOfferUrl}`);
  console.log(`Detailed Checkout: ${checkoutDetailedUrl}`);

  fs.writeFileSync('/Users/elbsferreiranobre/Documents/TB-IR-BASS-git/tools/combo_fodera_swing_created.json', JSON.stringify({
    productId: prodId,
    shortId,
    offerId: defaultOfferId,
    checkoutId,
    checkoutUrl,
    directOfferUrl,
    checkoutDetailedUrl,
    name: nome,
    price: preco
  }, null, 2));
}

run().catch(err => {
  console.error('ERRO FATAL:', err);
  process.exit(1);
});
