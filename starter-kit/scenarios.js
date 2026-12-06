export const options = {
  customMetrics: { business_failures: 'counter', checkout_success: 'rate', checkout_time: 'trend' },
  thresholds: { http_req_failed: ['rate<0.01'], business_failures: ['count==0'] },
  scenarios: {
    browsing: { exec: 'browse', rate: 20, maxVUs: 5, duration: '5s', thresholds: { checks: ['rate==1'] } },
    login: { exec: 'login', rate: 5, maxVUs: 3, duration: '5s', thresholds: { http_req_failed: ['rate==0'] } },
    checkout: { exec: 'checkout', executor: 'ramping-vus', startTime: '1s', startVUs: 0,
      stages: [{ duration: '2s', target: 3 }, { duration: '2s', target: 3 }, { duration: '1s', target: 0 }],
      thresholds: { checkout_success: ['rate==1'], checkout_time: ['p(99)<500'] } },
  },
};
const url = () => process.env.TARGET_URL ?? 'http://127.0.0.1:3000';
export async function browse({ http, check }) {
  check(await http.get(url()), { 'browsing returned 200': r => r.status === 200 && !r.error });
}
export async function login({ http, check }) {
  // Replace this demo request with your application's authentication workflow.
  check(await http.get(url()), { 'login returned 200': r => r.status === 200 && !r.error });
}
export async function checkout({ http, check, metrics, sleep }) {
  const response = await http.get(url());
  let success = false;
  try { success = response.status === 200 && !response.error && response.json().ok === true; } catch {}
  check(success, { 'checkout completed': value => value });
  metrics.checkout_success.add(success);
  metrics.business_failures.add(success ? 0 : 1);
  metrics.checkout_time.add(response.duration);
  await sleep(0.1);
}
