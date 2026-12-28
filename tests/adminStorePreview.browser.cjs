// Run against a seeded local Auth + Firestore emulator with one listed and one private product.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const origin = 'http://127.0.0.1:4174';

async function test(browser) {
  const { TEST_ADMIN_PASSWORD, TEST_LISTED_PRODUCT, TEST_PRIVATE_PRODUCT } = process.env;
  assert.ok(TEST_ADMIN_PASSWORD && TEST_LISTED_PRODUCT && TEST_PRIVATE_PRODUCT, 'Set emulator test fixtures');
  const health = await (await fetch(origin + '/livez')).json();
  assert.equal(health.previewIsolation?.projectId, 'demo-tejas-review');
  assert.equal(health.previewIsolation?.dryRunEnforced, true);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', route => /^http:\/\/(127\.0\.0\.1|localhost):(4174|18080|19099)\//.test(route.request().url())
    ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin + '/inventory/store-preview');
  await page.waitForURL(url => url.pathname === '/login');
  await page.goto(origin + '/login?portal=admin');
  await page.getByText(/Real Google accounts cannot/).waitFor();
  await page.getByPlaceholder('Username').first().fill('admin');
  await page.locator('input[type=password]').first().fill(TEST_ADMIN_PASSWORD);
  await page.getByRole('button', { name: /Sign In as Admin/i }).click();
  await page.getByRole('button', { name: /create manual order/i }).first().waitFor();
  await page.goto(origin + '/inventory');
  const controls = page.getByText('Merchant View & Banner Control Terminal');
  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 850 });
    if (width === 390) await controls.click();
    const link = page.getByRole('link', { name: width === 390 ? /Preview Store/ : /View Merchant Store/ });
    const [preview] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await preview.getByText(/Published products only/).waitFor();
    await preview.getByText(TEST_LISTED_PRODUCT, { exact: true }).first().waitFor();
    assert.equal(await preview.getByText(TEST_PRIVATE_PRODUCT, { exact: true }).count(), 0);
    assert.equal(await preview.locator('[title="Add to Cart"], #store-floating-cart-btn').count(), 0);
    assert.equal(await preview.getByRole('button', { name: /^Order \(/ }).count(), 0);
    await preview.locator('#catalog-search').fill(TEST_PRIVATE_PRODUCT);
    await preview.getByText('No products match your filters').waitFor();
    await preview.getByText('View Rates', { exact: true }).first().click();
    await preview.getByRole('button', { name: 'Close', exact: true }).last().click();
    await preview.getByText('Return to Inventory').click();
    await preview.getByText('Merchant View & Banner Control Terminal').waitFor();
    await preview.close();
    assert.equal(page.url(), origin + '/inventory');
    console.log('PASS admin catalog preview', width);
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
  try { await test(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
