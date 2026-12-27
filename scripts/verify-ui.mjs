import { chromium } from 'playwright';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import { setTimeout } from 'node:timers';

const testApiPort = '5011';
const testWebPort = '5183';
const memoryDb = await MongoMemoryServer.create({ instance: { dbName: 'krikbuzz_ui_test' } });
const server = spawn(
  'npx',
  [
    'concurrently',
    '-k',
    '-n',
    'api,web',
    'npm run build -w @krikbuzz/shared && npx -w @krikbuzz/api tsx src/server.ts',
    'npx -w @krikbuzz/web vite --bypass-lock',
  ],
  {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: testApiPort,
      WEB_PORT: testWebPort,
      CLIENT_URL: `http://localhost:${testWebPort}`,
      MONGODB_URI: memoryDb.getUri(),
      JWT_SECRET: 'ui-verification-jwt-secret-at-least-32-chars',
      JWT_EXPIRES_IN: '1d',
      BCRYPT_ROUNDS: '4',
      SIMULATOR_INTERVAL_MS: '600',
      GROQ_API_KEY: '',
    },
  },
);
let browser;
const errors = [];
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await globalThis.fetch(`http://localhost:${testWebPort}/api/ready`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch { /* Server is still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert(ready, 'Development servers and test database did not become ready');
  const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const base = `http://localhost:${testWebPort}`;
  mkdirSync('docs/screenshots', { recursive: true });
  const shots = [
    ['/', 1440, 900, 'home-desktop'], ['/', 390, 844, 'home-mobile'],
    ['/match/demo', 1440, 900, 'stadium-desktop'],
    ['/match/demo', 390, 844, 'stadium-mobile'],
    ['/arena', 1440, 900, 'fan-arena'], ['/ai', 1440, 900, 'ai-match-desk'],
  ];
  for (const [route, width, height, name] of shots) {
    await page.setViewportSize({ width, height });
    await page.goto(base + route);
    await page.waitForTimeout(850);
    await page.screenshot({ path: 'docs/screenshots/' + name + '.png' });
  }
  for (const width of [360, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ['/', '/match/demo', '/match/coastal-vs-metro', '/arena', '/ai', '/fan-zone', '/profile', '/rooms', '/rooms/boundary-club', '/login', '/signup', '/match/desert-vs-harbour']) {
      await page.goto(base + route);
      await page.waitForTimeout(150);
      await page.locator('main h1').first().waitFor();
      const result = await page.evaluate(() => ({
        overflow: globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
        broken: [...globalThis.document.images].filter(i => i.complete && !i.naturalWidth).map(i => i.src),
      }));
      assert(!result.overflow, 'Horizontal overflow at ' + width + ' ' + route);
      assert.equal(result.broken.length, 0, 'Broken images at ' + route);
    }
    console.log('Routes and overflow passed at', width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  await page.getByRole('heading', { name: /Every ball/ }).waitFor();
  await page.waitForTimeout(400);
  await page.mouse.move(700, 600);
  await page.mouse.wheel(0, 650);
  await page.waitForTimeout(1200);
  assert(await page.evaluate(() => globalThis.scrollY > 0), 'Smooth scrolling did not advance');
  const headerTop = await page.locator('header').evaluate(el => el.getBoundingClientRect().top);
  assert.equal(headerTop, 0, 'Header is not sticky');
  // Sign up a real fan account first so authenticated predictions can be tested in Stadium
  await page.goto(base + '/signup');
  await page.getByLabel('Display name').fill('Demo Fan');
  await page.getByLabel('Email', { exact: true }).fill('demo@example.com');
  await page.getByLabel('Password').fill('demopass123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('heading', { name: 'Demo Fan' }).waitFor();
  await page.getByText('VERIFIED FAN').waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByText('Live Stadium').click();
  await page.getByRole('button', { name: '6-10', exact: true }).click();
  await page.getByRole('button', { name: /Lock in Over/ }).click();
  await page.getByText(/Call confirmed · Over/).waitFor();
  await page.getByRole('tab', { name: 'Chat' }).click();
  await page.getByLabel('Chat message').fill('Great demo!');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByRole('tabpanel').getByText('Great demo!').waitFor();
  await page.getByRole('button', { name: /React to (Guest|Demo) Fan/ }).click();
  await page.getByRole('tab', { name: 'AI' }).click();
  await page.getByRole('button', { name: 'What is the current score?' }).click();
  await page.getByRole('tabpanel').getByText(/Coastal Strikers are \d+\/\d+/).waitFor();
  // Create and view a real authenticated Rivalry Room
  await page.goto(base + '/rooms');
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByLabel('Room name').fill('Test League');
  await page.getByRole('button', { name: 'Save room' }).click();
  await page.getByRole('heading', { name: 'Test League' }).waitFor();
  // Unauthenticated access to protected /profile redirects to /login after sign out
  await page.goto(base + '/profile');
  await page.getByRole('heading', { name: 'Demo Fan' }).waitFor();

  // Session persists on reload via sessionStorage + /api/users/me
  await page.reload();
  await page.getByRole('heading', { name: 'Demo Fan' }).waitFor();

  // Sign out clears session and redirects to /login
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor();

  // Protected /profile redirects when signed out
  await page.goto(base + '/profile');
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor();

  // Login flow
  await page.getByLabel('Email', { exact: true }).fill('demo@example.com');
  await page.getByLabel('Password').fill('demopass123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Demo Fan' }).waitFor();

  // Signed-in non-admin fan is blocked from /admin
  await page.goto(base + '/admin');
  await page.getByRole('heading', { name: 'Administrator access required' }).waitFor();

  // Verify two live browser clients both connect via WebSocket ('LIVE') and advance together
  const pageTwo = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  pageTwo.on('pageerror', e => errors.push(e.message));
  pageTwo.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await Promise.all([page.goto(base + '/match/demo'), pageTwo.goto(base + '/match/demo')]);
  await Promise.all([
    page.getByText('LIVE', { exact: true }).first().waitFor(),
    pageTwo.getByText('LIVE', { exact: true }).first().waitFor(),
  ]);
  const seqBefore = await page.getByText(/Seq #\d+/).textContent();
  await page.waitForFunction(
    (prev) => {
      const el = [...globalThis.document.querySelectorAll('p')].find((p) =>
        /Seq #\d+/.test(p.textContent || ''),
      );
      return el && el.textContent !== prev;
    },
    seqBefore,
    { timeout: 6000 },
  );
  const seqPage1 = await page.getByText(/Seq #\d+/).textContent();
  await pageTwo.waitForFunction(
    (target) => {
      const el = [...globalThis.document.querySelectorAll('p')].find((p) =>
        /Seq #\d+/.test(p.textContent || ''),
      );
      return el && el.textContent === target;
    },
    seqPage1,
    { timeout: 4000 },
  );
  await pageTwo.close();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(base);
  assert(await page.evaluate(() => globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches));
  assert(!(await page.locator('html').evaluate(el => el.classList.contains('lenis-smooth'))), 'Reduced motion should use native scrolling');
  assert.deepEqual(errors, [], 'Browser console errors');
  console.log('Mobile navigation, prediction, chat, reactions, AI, rooms, signup, login, logout and reduced motion passed.');
  console.log('Screenshots saved to docs/screenshots/.');
} finally {
  await browser?.close();
  try { process.kill(-server.pid, 'SIGTERM'); } catch { /* Process already stopped. */ }
  await memoryDb.stop();
}
