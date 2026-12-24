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

async function checkAdminThemeAndSidebar(page, mobile, initialTheme) {
  await page.goto(origin + '/placed-orders');
  const portal = page.locator('[data-admin-portal="true"]');
  const modeButton = theme => page.getByRole('button', { name: `Switch to ${theme} mode`, exact: true });
  const nextTheme = initialTheme === 'dark' ? 'light' : 'dark';
  await modeButton(nextTheme).waitFor();
  await portal.evaluate(element => {
    // Capture computed colors at the end of the click, before a transition could finish.
    const sidebar = element.querySelector('aside');
    const sidebarBefore = getComputedStyle(sidebar).backgroundColor;
    document.addEventListener('click', () => {
      const root = document.documentElement;
      window.themeSwitchSample = {
        mode: root.style.colorScheme,
        shell: getComputedStyle(element).backgroundColor,
        sidebar: getComputedStyle(sidebar).backgroundColor,
        sidebarBefore,
        colorTransition: sidebar.getAnimations().some(animation => animation.transitionProperty === 'background-color'),
        saved: localStorage.getItem('theme'),
      };
    }, { once: true });
  });
  await modeButton(nextTheme).click();
  const sample = await page.evaluate(() => window.themeSwitchSample);
  assert.equal(sample.mode, nextTheme);
  assert.equal(sample.saved, nextTheme);
  assert.equal(sample.shell, nextTheme === 'dark' ? 'rgb(9, 9, 11)' : 'rgb(248, 250, 252)');
  assert.notEqual(sample.sidebar, sample.sidebarBefore);
  assert.equal(sample.colorTransition, false);

  await page.reload();
  await modeButton(initialTheme).waitFor();
  const toggleMenu = page.getByTitle('Toggle Menu');
  if (mobile) await toggleMenu.click();
  const navigation = page.getByRole('navigation', { name: 'Workspace navigation' });
  const orders = navigation.getByRole('button', { name: 'Orders & logistics' });
  const accounts = navigation.getByRole('button', { name: 'Accounts' });
  const management = navigation.getByRole('button', { name: 'Management' });
  for (const group of [orders, accounts, management]) {
    assert.equal(await group.getAttribute('aria-expanded'), 'true');
  }
  await accounts.click();
  await management.click();
  assert.equal(await accounts.getAttribute('aria-expanded'), 'false');
  assert.equal(await management.getAttribute('aria-expanded'), 'false');
  await accounts.click();
  assert.equal(await management.getAttribute('aria-expanded'), 'false');
  await navigation.getByRole('link', { name: 'Payments', exact: true }).click();
  await page.waitForURL('**/payments');
  await modeButton(initialTheme).waitFor();
  if (mobile && await navigation.isVisible()) {
    const { width, height } = page.viewportSize();
    await page.mouse.click(width - 10, height / 2);
    await navigation.waitFor({ state: 'hidden' });
  }
  await modeButton(initialTheme).click();

  if (!mobile) {
    // The public landing page loads a second Tailwind stylesheet that stays in the document.
    await page.goto(origin + '/about');
    await page.getByRole('button', { name: 'Open sign in options' }).click();
    await page.getByRole('button', { name: 'Admin Console', exact: true }).click();
    await page.waitForURL('**/admin');
    await modeButton(nextTheme).click();
    assert.equal(await portal.evaluate(element => getComputedStyle(element).backgroundColor), sample.shell);
    await modeButton(initialTheme).click();
  }
}

async function check(browser, mobile, theme) {
  const width = mobile ? 390 : 1440;
  const height = mobile ? 844 : 900;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile, colorScheme: theme, serviceWorkers: 'block',
  });
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
      return route.continue();
    });
    await context.addInitScript(({ origin, theme }) => {
      if (location.origin !== origin) return;
      if (!localStorage.getItem('theme')) localStorage.setItem('theme', theme);
      localStorage.setItem('tejas_auth_user_v1', JSON.stringify({ role: 'admin', username: 'admin', name: 'Review Fixture', email: 'review@example.invalid' }));
      localStorage.setItem('userPhone', '7000000009');
      localStorage.setItem('stakeholders_v2', JSON.stringify({ buyers: [
        { id: 'test-buyer-alpha', name: 'Synthetic Alpha', phone: '7000000001' },
        { id: 'test-buyer-beta', name: 'Synthetic Beta' },
      ] }));
      localStorage.setItem('placed_orders', JSON.stringify([{
        id: 'TC-SYNTH001', supplier: 'Synthetic Mill', buyer: 'Synthetic Beta',
        product: 'Synthetic rice', status: 'Approved', qty: 25, rate: 4100,
        sellerEmail: 'mill@example.invalid', poEmailStatus: 'Failed', poEmailError: 'Simulated provider error',
        placedAt: '2026-12-20T04:00:00Z',
      }]));
    }, { origin, theme });

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await checkAdminThemeAndSidebar(page, mobile, theme);
    await page.goto(origin + '/admin');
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

    await page.goto(origin + '/placed-orders');
    await page.getByText('PO Email: Failed', { exact: true }).waitFor();
    assert.equal(await page.getByText('PO Email: Queued', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Track Email', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Purchase Order Email Tracking' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open draft in Gmail' }).count(), 0, 'Isolated preview must not open external Gmail');
    await page.goto(origin + '/placed-orders');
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
