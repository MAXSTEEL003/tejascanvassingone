const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const origin = process.env.TEST_APP_ORIGIN || 'http://127.0.0.1:4175';

async function expectInViewport(locator, width, height) {
  const box = await locator.boundingBox();
  assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
    `Expected element within ${width} × ${height}, found ${JSON.stringify(box)}`);
}

async function checkWorkspaceHeader(page, width, height) {
  await expectInViewport(page.getByRole('link', { name: 'Account settings', exact: true }), width, height);
  const updates = page.getByRole('button', { name: 'Order updates', exact: true });
  await updates.click();
  const updatesPanel = page.getByRole('region', { name: 'Order updates' });
  await expectInViewport(updatesPanel, width, height);
  assert.equal(await updatesPanel.getByRole('link', { name: 'PO notification history' }).getAttribute('href'), '/settings');
  assert.equal(await updatesPanel.getByText('Payment Record Updated', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await updatesPanel.waitFor({ state: 'hidden' });

  await updates.click();
  await updatesPanel.getByRole('link', { name: 'PO notification history' }).click();
  await page.waitForURL('**/settings');
  await page.getByRole('alert').filter({ hasText: 'Sign in again to see notification history.' }).waitFor();
  assert.equal(await page.getByText('No dispatch records were returned.', { exact: true }).count(), 0);
  await page.goto(origin + '/admin');

  const searchTrigger = page.getByRole('button', { name: 'Search workspace', exact: true });
  await searchTrigger.focus();
  await page.keyboard.press('Enter');
  const searchDialog = page.getByRole('dialog', { name: 'Search workspace' });
  const input = searchDialog.getByRole('combobox', { name: 'Search records and pages' });
  await input.waitFor();
  assert.equal(await input.evaluate(element => element === document.activeElement), true);
  await input.fill('fixture-does-not-exist');
  await searchDialog.getByText(/No matches found/).waitFor();
  await input.press('ArrowDown');
  await input.fill('Aging & Overdue Payments');
  await searchDialog.getByRole('option', { name: /Aging & Overdue Payments/ }).waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
  await page.waitForURL('**/payments');
  await searchDialog.waitFor({ state: 'hidden' });
  await page.getByText('0 in loaded records', { exact: true }).waitFor();
  await page.goto(origin + '/admin');
  await searchTrigger.waitFor();
  await searchTrigger.focus();
  await page.keyboard.press('Control+k');
  await input.waitFor();
  await page.keyboard.press('Shift+Tab');
  const closeSearch = searchDialog.getByRole('button', { name: 'Close search' });
  assert.equal(await closeSearch.evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await input.evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Escape');
  await searchDialog.waitFor({ state: 'hidden' });
  assert.equal(await searchTrigger.evaluate(element => element === document.activeElement), true);
}

async function check(browser, mobile, theme) {
  const width = mobile ? 390 : 1440;
  const height = mobile ? 844 : 900;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile, colorScheme: theme === 'light' ? 'dark' : 'light', serviceWorkers: 'block',
  });
  try {
    let verified = false;
    // Only substitute the Firestore read in the isolated Vite browser fixture.
    // Exercise the real directory resolver, resend handler and API client.
    const attempts = [];

    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.endsWith('/src/services/whatsAppDirectory.ts')) {
        const response = await route.fetch();
        const body = (await response.text()).replace(/const snapshot = await getDocsFromServer\(.*?;/,
          'const snapshot = { docs: window.testBuyers.map(b => ({ data: () => b, id: b.id })) };');
        assert.ok(body.includes('window.testBuyers'));
        return route.fulfill({ response, body });
      }
      if (url.pathname.endsWith('/notifications/retry')) attempts.push(route.request().postDataJSON());
      if (url.pathname === '/api/auth/verify') return route.fulfill({status:verified ? 200 : 401,json:{valid:verified,user:{role:'admin'}}});
      if (url.pathname === '/api/dispatch-history') return route.fulfill({status:401,json:{}});
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
      return route.continue();
    });
    await context.addInitScript(({ origin, theme }) => {
      if (location.origin !== origin) return;
      if (theme === 'dark') localStorage.setItem('theme', theme);
      localStorage.setItem('tejas_auth_token_v1', [btoa(JSON.stringify({alg:'HS256'})),
        btoa(JSON.stringify({role:'admin',sub:'review',username:'admin',exp:4102444800})),btoa('synthetic')].join('.'));
      localStorage.setItem('tejas_auth_user_v1', JSON.stringify({ role: 'admin', username: 'admin', name: 'Review Fixture', email: 'review@example.invalid' }));
      localStorage.setItem('userPhone', '7000000009');
      localStorage.setItem('stakeholders_v2', JSON.stringify({ buyers: [
        { id: 'test-buyer-alpha', name: 'Synthetic Alpha', phone: '7000000001' },
        { id: 'test-buyer-beta', name: 'Synthetic Beta' },
      ] }));
      localStorage.setItem('placed_orders', JSON.stringify([{
        id: 'TC-SYNTH001', isManual: true, phone: '7000000002', whatsappRecipientBuyer: 'synthetic beta',
        whatsappStatus: 'Delivered', supplier: 'Synthetic Mill', buyer: 'Synthetic Beta',
        product: 'Synthetic rice', status: 'Approved', qty: 25, rate: 4100,
        sellerEmail: 'mill@example.invalid', poEmailStatus: 'Failed', poEmailError: 'Simulated provider error',
        placedAt: '2026-12-20T04:00:00Z',
      }]));
    }, { origin, theme });

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.clock.setFixedTime(new Date('2026-12-28T04:29:59Z'));
    await page.goto(origin + '/admin');
    await page.getByPlaceholder('Username', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => [localStorage, sessionStorage].every(storage =>
      storage.getItem('tejas_auth_token_v1') === null && storage.getItem('tejas_auth_user_v1') === null
    )), true, '401 must clear the rejected session before sign-in');
    assert.equal(await page.getByRole('link',{name:'Account settings'}).count(),0);
    verified = true;
    await page.reload();
    const account = page.getByRole('link', { name: 'Account settings', exact: true });
    await account.click();
    await page.getByRole('heading', { name: 'Weekly Firestore backup' }).waitFor();
    const mark = page.getByRole('button', { name: 'Mark done', exact: true });
    const badge = page.getByTitle('Weekly Firestore backup due');
    assert.equal(await mark.count(), 0);
    await page.clock.setFixedTime(new Date('2026-12-28T04:30:00Z'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await badge.waitFor();
    await mark.click();
    await badge.waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await badge.waitFor();
    await mark.click();
    await page.clock.setFixedTime(new Date('2027-01-04T04:30:00Z'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await mark.waitFor();
    await page.goto(origin + '/admin');
    if (!mobile) {
      // Navigate without unloading the About CSS chunk.
      await page.goto(origin + '/about');
      const trigger = page.getByLabel('Open sign in options');
      await trigger.evaluate(el => el.click());
      const close = page.getByRole('button', { name: 'Close dialog' });
      await close.waitFor();
      assert.equal(await close.evaluate(el => getComputedStyle(el).cursor), 'pointer');
      await close.click();
      await page.evaluate(() => {
        history.pushState({}, '', '/admin');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    }
    const heading = page.getByRole('heading', { name: /Procurement & Orders/i }).first();
    await heading.waitFor();
    await expectTheme();
    async function expectTheme() {
      const isDark = theme === 'dark';
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), isDark);
      await page.waitForFunction(dark => {
        const root = document.querySelector('[data-admin-portal="true"]');
        const bg = root && getComputedStyle(root).backgroundColor;
        return bg === (dark ? 'rgb(9, 9, 11)' : 'rgb(248, 250, 252)');
      }, isDark, { timeout: 5000 });
    }
    await checkWorkspaceHeader(page, width, height);
    const launch = page.getByRole('button', { name: 'Create Manual Order', exact: true }).filter({ visible: true }).first();
    await launch.click();
    const dialog = page.getByRole('dialog', { name: 'Manual Procurement Entry' });
    const book = dialog.getByRole('button', { name: 'Confirm & Book Manual Order' });
    const buyer = dialog.getByLabel(/Buyer Entity/);
    await expectInViewport(buyer, width, height);
    await expectInViewport(book, width, height);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark');
    await book.click();
    await dialog.getByText('Enter a buyer.', { exact: true }).waitFor();
    assert.equal(await buyer.evaluate(input => input === document.activeElement), true);

    await buyer.fill('Synthetic Alpha');
    await buyer.press('Tab');
    const phone = dialog.getByRole('textbox', { name: /WhatsApp number for/ });
    assert.equal(await phone.inputValue(), '917000000001');
    await buyer.fill('Synthetic Beta');
    await buyer.press('Tab');
    assert.equal(await phone.inputValue(), '');
    await dialog.getByText(/WhatsApp unavailable until/).waitFor();

    const product = dialog.getByLabel(/Brand Name/);
    await product.fill('Synthetic rice');
    await product.press('Tab');
    await dialog.getByLabel(/Volume/).fill('-5');
    await dialog.getByLabel(/Rate/).fill('0');
    await book.click();
    await dialog.getByText(/quantity greater than/).waitFor();
    await dialog.getByText(/rate greater than/).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('procurement_requests') || '[]').length), 0);

    await dialog.getByLabel(/Volume/).fill('25');
    await dialog.getByLabel(/Rate/).fill('4100');
    if (mobile) {
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, 'height', { configurable: true, value: 420 });
        visualViewport.dispatchEvent(new Event('resize'));
      });
      await expectInViewport(book, width, 420);
      await dialog.getByPlaceholder(/e.g. 50kg bags/).scrollIntoViewIfNeeded();
      await expectInViewport(book, width, 420);
      await page.evaluate(() => {
        delete visualViewport.height;
        visualViewport.dispatchEvent(new Event('resize'));
      });
    }
    await book.click();
    await dialog.waitFor({ state: 'hidden' });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('procurement_requests') || '[]'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].buyer, 'Synthetic Beta');
    assert.equal(saved[0].phone, undefined);
    if (!mobile) assert.equal(await launch.evaluate(button => button === document.activeElement), true);

    // In-app navigation must preserve the verified workspace across route groups.
    await page.evaluate(() => {
      window.accessFlash = false;
      window.accessObserver = new MutationObserver(records => {
        for (const record of records) {
          if ([...record.addedNodes].some(node => node.textContent === 'Checking access…')) {
            window.accessFlash = true;
          }
        }
      });
      window.accessObserver.observe(document.body, { childList: true, subtree: true });
      history.pushState({}, '', '/placed-orders');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.getByText('PO Email: Failed', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => {
      window.accessObserver.disconnect();
      return window.accessFlash;
    }), false, 'Navigation from dashboard must not restart access verification');
    assert.equal(await page.getByText('PO Email: Queued', { exact: true }).count(), 0);
    for (const name of ['Resend Email', 'Resend WhatsApp']) {
      const button = page.getByRole('button', { name, exact: true }).first();
      await button.waitFor();
      assert.equal(await button.isEnabled(), true);
    }
    assert.equal(await page.getByText(/Open WhatsApp Web on each buyer row/).count(), 0);
    await page.getByRole('button', { name: 'Track Email', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Purchase Order Email Tracking' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open draft in Gmail' }).count(), 0, 'Isolated preview must not open external Gmail');
    await page.goto(origin + '/placed-orders');
    const remove = page.getByTitle('Delete placed order #TC-SYNTH001', { exact: true });
    await remove.waitFor();
    assert.equal(await page.getByRole('button', { name: 'Archive Orders in View' }).count(), 0);
    await remove.click();
    const confirmation = page.getByRole('dialog', { name: 'Delete order #TC-SYNTH001?' });
    await confirmation.waitFor();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await confirmation.waitFor({state:'hidden'});
    assert.ok(await remove.isVisible());
    await page.getByRole('button', { name: 'View / Edit PO' }).first().click();
    const send = page.getByRole('button', { name: 'Send PO email', exact: true });
    await expectInViewport(send, width, height);
    const recipient = page.getByPlaceholder('e.g. saitejapbrm@gmail.com');
    assert.equal(await recipient.inputValue(), 'mill@example.invalid');
    if (theme === 'dark') {
      assert.notEqual(await recipient.evaluate(input => getComputedStyle(input).color), 'rgb(0, 0, 0)');
    }
    await page.goto(origin + '/offline-orders');
    await page.getByRole('button', { name: 'Create Offline Order', exact: true }).click();
    const offlineDialog = page.getByRole('dialog', { name: 'Offline Procurement Entry' });
    const place = offlineDialog.getByRole('button', { name: 'Confirm & Place Offline Order' });
    await expectInViewport(place, width, height);
    await offlineDialog.getByRole('button', { name: 'Add sub-order' }).click();
    await offlineDialog.getByRole('button', { name: 'Sub-order 2' }).waitFor();
    await place.click();
    await offlineDialog.getByText('Enter a supplier.', { exact: true }).waitFor();
    await page.goto(origin + '/placed-orders');
    await page.evaluate(() => {
      window.testBuyers = ['Synthetic Beta', 'Another buyer'].map((name, i) => ({
        id: 'BUY-' + i, type: 'buyers', name, phone: '7000000002',
      }));
    });
    const dialogs = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.type()); await dialog.dismiss(); });
    const resendButton = page.getByRole('button', { name: 'Resend WhatsApp', exact: true }).first();
    await resendButton.click();
    await page.getByText(/No unique active buyer number for Synthetic Beta/).first().waitFor();
    assert.equal(attempts.length, 0);
    await page.evaluate(() => window.testBuyers.pop());
    const retry = page.waitForResponse(res => res.url().endsWith('/notifications/retry'), { timeout: 10000 });
    await page.getByRole('button', { name: 'Resend WhatsApp', exact: true }).first().click();
    const payload = (await retry).request().postDataJSON();
    assert.deepEqual(dialogs, []);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(attempts.length, 1);
    assert.equal(payload.channel, 'whatsapp');
    assert.deepEqual(payload.whatsappRequests.map(item => item.to), ['917000000002']);
    assert.deepEqual(errors, []);
    console.log(`PASS ${mobile ? 'mobile' : 'desktop'} ${theme}`);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.TEST_CHROMIUM_PATH ? { executablePath: process.env.TEST_CHROMIUM_PATH } : {}),
  });
  try {
    for (const mobile of [true, false]) {
      for (const theme of ['light', 'dark']) await check(browser, mobile, theme);
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
