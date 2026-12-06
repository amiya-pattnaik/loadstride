// Start npm run demo:auth-server, then npm run test:transactions.
export const options = {
  vus: 2, iterations: 4,
  thresholds: { checks: ['rate==1'], http_req_failed: ['rate==0'] },
  // Demo limits only: choose requirements appropriate to your application.
  scopedThresholds: [
    { scope: 'endpoint', source: 'http', method: 'POST', name: '/api/login',
      thresholds: { duration: ['p(95)<5000'], failures: ['rate==0'] } },
    { scope: 'transaction', name: 'shopping journey',
      thresholds: { duration: ['p(95)<15000'], failures: ['count==0'], checks: ['rate==1'] } },
  ],
};

export default async function ({ http, check, transaction, vu }) {
  const base = (process.env.TARGET_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
  const username = process.env.LOADSTRIDE_USERNAME ?? `demo-user-${vu}`;
  const password = process.env.LOADSTRIDE_PASSWORD ?? 'demo-password';
  await transaction('shopping journey', async () => {
    await transaction('login', async () => {
      const response = await http.post(`${base}/api/login`, JSON.stringify({ username, password }), {
        name: '/api/login', headers: { 'content-type': 'application/json' },
      });
      if (!check(response, { 'login succeeded': r => r.status === 200 })) throw new Error(`Demo login failed (HTTP ${response.status})`);
    });
    await transaction('view profile', async () => {
      const response = await http.get(`${base}/api/me`, { name: '/api/me' });
      check(response, { 'profile belongs to user': r => r.status === 200 && r.json().username === username });
    });
    await transaction('add to cart', async () => {
      const response = await http.post(`${base}/api/cart`, JSON.stringify({ productId: 'demo-product', quantity: 1 }), {
        name: '/api/cart', headers: { 'content-type': 'application/json' },
      });
      check(response, { 'cart updated': r => r.status === 201 && r.json().added === true && r.json().username === username });
    });
  });
}
