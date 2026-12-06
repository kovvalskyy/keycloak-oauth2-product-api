import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test as base } from '@playwright/test';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const appUrl = 'http://localhost:8090';
const realmUrl = 'http://localhost:8082/realms/project';

const test = base.extend({
  compose: [async ({}, use) => {
    const project = `oauth-test-${randomUUID().slice(0, 8)}`;
    const directory = await mkdtemp(path.join(tmpdir(), 'product-oauth-test-'));
    const env = {
      ...process.env,
      APP_VERSION: project,
      APP_PORT: '8090',
      KEYCLOAK_PORT: '8082',
      POSTGRES_DB: 'itemsdb',
      REDIS_URL: 'redis://redis:6379',
      COMPOSE_PROFILES: '',
      COMPOSE_DISABLE_ENV_FILE: '1'
    };
    const docker = (args, timeout = 60_000) =>
      exec('docker', args, { cwd: directory, env, timeout, maxBuffer: 8 * 1024 * 1024 });
    const compose = (...args) => docker(
      ['compose', '-f', 'docker-compose.yml', '--project-name', project, ...args],
      args[0] === 'up' ? 180_000 : 60_000
    );

    let starting = false;
    try {
      await cp(path.join(root, 'docker-compose.yml'), path.join(directory, 'docker-compose.yml'));
      for (const component of ['backend', 'keycloak', 'nginx']) {
        await cp(path.join(root, component), path.join(directory, component), {
          recursive: true,
          filter: (source) => !['node_modules', '.env', '.git'].includes(path.basename(source))
        });
      }
      await mkdir(path.join(directory, 'secrets'));
      for (const name of ['db_user.txt', 'db_password.txt']) {
        await cp(path.join(root, 'secrets', `${name}.example`), path.join(directory, 'secrets', name));
      }
      starting = true;
      await compose('up', '-d', '--build', 'nginx');
      await expect.poll(async () => {
        const response = await fetch(`${realmUrl}/.well-known/openid-configuration`, {
          signal: AbortSignal.timeout(2000)
        }).catch(() => undefined);
        return response?.status;
      }, { timeout: 90_000 }).toBe(200);
      await use(compose);
    } finally {
      try {
        if (starting) await compose('down', '--volumes', '--remove-orphans');
      } finally {
        try {
          if (starting) {
            const { stdout } = await docker([
              'image', 'ls', '--filter', `reference=*:${project}`, '--format', '{{.Repository}}:{{.Tag}}'
            ]);
            const tags = stdout.trim().split(/\s+/).filter(Boolean);
            if (tags.length) await docker(['image', 'rm', '--no-prune', ...tags]);
          }
        } finally {
          await rm(directory, { recursive: true, force: true, maxRetries: 3 });
        }
      }
    }
  }, { scope: 'worker', timeout: 300_000 }]
});

async function signIn(browser, account) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(appUrl);
    await page.getByRole('button', { name: 'Zaloguj', exact: true }).click();
    await page.locator('#username').fill(account);
    await page.locator('#password').fill(account);
    await page.locator('#kc-login').click();
    await page.waitForURL(`${appUrl}/`);
    await expect(page.locator('.auth-wrap span')).toContainText(`${account} (`);
    const token = await page.evaluate(() => sessionStorage.getItem('access_token'));
    expect(token).toBeTruthy();
    return { Authorization: `Bearer ${token}` };
  } finally {
    await context.close();
  }
}

test('anonymous requests are rejected and writes require the administrator role', async ({ compose, browser, request }) => {
  const url = `${appUrl}/api/items`;
  expect((await request.get(url)).status()).toBe(401);

  const user = await signIn(browser, 'user');
  expect((await request.get(url, { headers: user })).status()).toBe(200);
  expect((await request.post(url, {
    headers: user, data: { name: 'Regular user product' }
  })).status()).toBe(403);

  const admin = await signIn(browser, 'admin');
  const created = await request.post(url, { headers: admin, data: { name: 'Administrator product' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const updated = await request.put(`${url}/${id}`, { headers: admin, data: { name: 'Updated product' } });
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toMatchObject({ name: 'Updated product' });
  expect((await request.delete(`${url}/${id}`, { headers: admin })).status()).toBe(204);
});

test('product writes and statistics remain available during a Redis outage', async ({ compose, browser, request }) => {
  const admin = await signIn(browser, 'admin');
  const statsUrl = `${appUrl}/api/stats`;
  const itemsUrl = `${appUrl}/api/items`;
  const healthUrl = `${appUrl}/health`;
  const before = await request.get(statsUrl, { headers: admin });
  expect(before.status()).toBe(200);
  const { itemsCount } = await before.json();

  await compose('stop', '-t', '3', 'redis');
  try {
    const health = await request.get(healthUrl, { timeout: 4500 });
    expect(health.status()).toBe(503);
    expect(await health.json()).toMatchObject({ postgres: 'ok', redis: 'error' });

    const created = await request.post(itemsUrl, {
      headers: admin, data: { name: 'Product saved during Redis outage' }, timeout: 4500
    });
    expect(created.status()).toBe(201);
    const { id } = await created.json();
    const stats = await request.get(statsUrl, { headers: admin, timeout: 4500 });
    expect(stats.status()).toBe(200);
    expect(stats.headers()['x-cache']).toBe('BYPASS');
    expect(await stats.json()).toMatchObject({ itemsCount: itemsCount + 1 });
    expect((await request.delete(`${itemsUrl}/${id}`, { headers: admin, timeout: 4500 })).status()).toBe(204);
  } finally {
    await compose('start', 'redis');
  }

  await expect.poll(async () => (await request.get(healthUrl, { timeout: 4500 })).status()).toBe(200);
});
