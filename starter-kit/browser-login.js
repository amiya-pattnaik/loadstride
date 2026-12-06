// npm run demo:auth-server, then run this script with --no-env.
export const options = {
  engine: 'browser', vus: 1, iterations: 1, timeout: '15s',
  browser: { type: 'chromium', headless: true, processes: 1, session: 'iteration' },
  thresholds: { browser_req_failed: ['rate==0'], browser_page_errors: ['count==0'], checks: ['rate==1'] },
  scopedThresholds: [
    { scope: 'transaction', name: 'login', thresholds: { duration: ['p(95)<15000'], failures: ['count==0'] } },
    { scope: 'transaction', name: 'add to cart', thresholds: { failures: ['rate==0'], checks: ['rate==1'] } },
  ],
};

export default async function ({ page, expect, check, transaction, vu }) {
  const username = process.env.LOADSTRIDE_USERNAME ?? `demo-user-${vu}`;
  const password = process.env.LOADSTRIDE_PASSWORD ?? 'demo-password';
  await transaction('login', async () => {
    await page.goto(process.env.TARGET_URL ?? 'http://127.0.0.1:3001');
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await expect(page.locator('#output')).toContainText('access_token');
  });
  await transaction('view profile', async () => {
    await page.getByRole('button', { name: 'View profile' }).click();
    await expect(page.locator('#output')).toContainText(username);
  });
  await transaction('add to cart', async () => {
    await page.getByRole('button', { name: 'Add demo item' }).click();
    await expect(page.locator('#output')).toContainText('"added":true');
    check(await page.locator('#output').textContent(), { 'cart belongs to this user': text => text.includes(username) });
  });
}
