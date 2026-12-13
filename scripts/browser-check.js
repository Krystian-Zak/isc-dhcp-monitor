import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
import { passwordDigest } from '../src/auth.js';
import { demoConfig } from '../src/demo.js';
import { Store } from '../src/store.js';
import { createApplication } from '../src/http.js';

const demoStore = new Store(':memory:', demoConfig(3005).collection);
const privateStore = new Store(':memory:', demoConfig(3005).collection);
const password = randomBytes(24).toString('hex');
privateStore.setAccount('fixture-admin', await passwordDigest(password));
const pictures = process.argv.includes('--screenshots');
const screenshotTime = new Date('2026-01-15T12:34:00Z');
const channel = process.env.PLAYWRIGHT_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined);
const open = [];
let browser;

async function site(store, demo) {
  const config = demoConfig(3005);
  const application = createApplication(config, store, { demo, now: demo && pictures ? () => screenshotTime.valueOf() : Date.now });
  open.push(application);
  await new Promise((resolve, reject) => {
    application.server.once('error', reject);
    application.server.listen(0, '127.0.0.1', resolve);
  });
  const host = '127.0.0.1:' + application.server.address().port;
  config.listen.allowedHosts = [host];
  return 'http://' + host;
}

async function image(page, name) {
  if (!pictures) return;
  await page.screenshot({ path: 'docs/images/' + name + '.png', animations: 'disabled', fullPage: false });
}

async function heading(page, text) {
  await page.getByRole('heading', { name: text, exact: true }).waitFor();
}

try {
  const url = await site(demoStore, true);
  const privateUrl = await site(privateStore, false);
  if (pictures) await mkdir('docs/images', { recursive: true });
  browser = await chromium.launch({ channel });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1120 }, timezoneId: 'UTC', acceptDownloads: true });
  const page = await desktop.newPage();
  if (pictures) await page.clock.setFixedTime(screenshotTime);
  const browserErrors = [];
  const origins = new Set([url, privateUrl]);
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('request', request => assert.ok(origins.has(new URL(request.url()).origin), 'Unexpected external browser request'));
  await page.goto(url);
  await heading(page, 'Network overview');
  await page.getByText('320', { exact: true }).waitFor();
  await page.getByText('Demo mode', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Lease activity' }).waitFor();
  await image(page, 'dashboard');
  const trend = page.locator('.chart-frame').first();
  await trend.focus();
  await trend.press('ArrowRight');
  await trend.locator('output').waitFor();
  await trend.press('Escape');

  const navigate = name => page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
  await navigate('Networks');
  await heading(page, 'Networks & pools');
  await page.getByText('Gaps indicate periods without collected observations.').waitFor();
  await image(page, 'networks');
  await page.getByRole('link', { name: 'View leases' }).first().click();
  await heading(page, 'Lease inventory');
  await page.getByRole('columnheader', { name: /IP address/ }).waitFor();
  await page.keyboard.press('/');
  assert.equal(await page.locator(':focus').getAttribute('name'), 'search');
  await page.getByRole('searchbox').fill('192.0.2.32');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  const firstIp = page.getByText('192.0.2.32', { exact: true }).first();
  await firstIp.waitFor();
  await page.getByRole('link', { name: '02:00:00:00:00:01' }).first().click();
  await heading(page, 'Studio workstation');
  await page.getByText('workstation-07', { exact: true }).first().waitFor();
  await image(page, 'device-profile');
  await page.getByLabel('Note', { exact: true }).fill('Browser fixture annotation');
  await page.getByRole('button', { name: 'Save annotation' }).click();
  await page.getByText('Device annotation saved.').waitFor();

  await navigate('Event history');
  await heading(page, 'Event history');
  await page.getByRole('heading', { name: 'Event timeline' }).waitFor();
  await page.getByText(/Collected history: .* to /).waitFor();
  await page.getByText(/Retention: up to /).waitFor();
  if (pictures) await page.locator('#toast').waitFor({ state: 'hidden' });
  await image(page, 'event-history');
  await page.getByRole('combobox', { name: 'Event type' }).selectOption('NAK');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await page.waitForFunction(() => location.hash.includes('kind=NAK') && document.querySelectorAll('tbody tr .chip').length > 0);
  assert.ok((await page.locator('tbody tr .chip').allTextContents()).every(value => value === 'NAK'));
  await page.getByRole('button', { name: 'Open' }).first().click();
  await page.getByRole('dialog').getByText(/DHCPNAK/).last().waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()]);
  assert.equal(download.suggestedFilename(), 'dhcp-events.csv');

  await page.getByRole('combobox', { name: 'Language' }).selectOption('pl-PL');
  await heading(page, 'Historia zdarzeń');
  assert.equal(await page.locator('html').getAttribute('lang'), 'pl-PL');
  await page.getByRole('combobox', { name: 'Język' }).selectOption('de-DE');
  await heading(page, 'Ereignisverlauf');
  await page.getByRole('combobox', { name: 'Sprache' }).selectOption('en-US');
  await heading(page, 'Event history');
  await navigate('Diagnostics');
  await page.getByRole('link', { name: /192\.0\.2\.10 · 2/ }).click();
  await page.getByText('Exact IP: 192.0.2.10').waitFor();
  assert.equal(await page.locator('tbody tr').count(), 2);
  await page.getByRole('link', { name: 'gateway', exact: true }).click();
  await heading(page, 'gateway');
  await page.getByText(/This device has a reservation/).waitFor();
  if (pictures) await page.locator('#toast').waitFor({ state: 'hidden' });
  await image(page, 'reservation-profile');
  await navigate('Settings');
  await page.getByRole('checkbox', { name: 'Display times in UTC' }).check();
  assert.ok(await page.getByRole('checkbox', { name: 'Display times in UTC' }).isChecked());
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, hasTouch: true, timezoneId: 'UTC' });
  const phone = await mobile.newPage();
  if (pictures) await phone.clock.setFixedTime(screenshotTime);
  await phone.goto(url);
  await heading(phone, 'Network overview');
  await phone.getByRole('heading', { name: 'Lease activity' }).waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await phone.getByRole('navigation').getByRole('link', { name: 'Leases' }).click();
  await phone.getByRole('searchbox').waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await phone.goBack();
  await phone.getByRole('heading', { name: 'Lease activity' }).waitFor();
  await image(phone, 'mobile');

  const signedInPage = await desktop.newPage();
  await signedInPage.goto(privateUrl);
  await heading(signedInPage, 'Sign in');
  await signedInPage.getByLabel('Username').fill('fixture-admin');
  await signedInPage.getByLabel('Password', { exact: true }).fill(password);
  await signedInPage.getByRole('button', { name: 'Sign in' }).click();
  await heading(signedInPage, 'Network overview');
  await signedInPage.getByRole('button', { name: 'Sign out' }).click();
  await heading(signedInPage, 'Sign in');
  await delay(100);
  assert.deepEqual(browserErrors, []);
  console.log('Browser smoke passed: desktop, mobile, charts, leases, notes, event filters, export, locales, theme and authentication.');
} finally {
  await browser?.close();
  for (const application of open) {
    application.server.close();
    application.server.closeAllConnections();
    await application.stop();
  }
  demoStore.close();
  privateStore.close();
}
