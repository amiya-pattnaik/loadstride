export const options = {
  vus: 5,
  duration: '10s',
  thresholds: {
    http_req_duration: ['p(99)<500'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate==1'],
  },
};

export default async function ({ http, check, sleep }) {
  const response = await http.get(process.env.TARGET_URL ?? 'http://127.0.0.1:3000');
  check(response, {
    'status is 200': r => r.status === 200 && !r.error,
    'body is valid': r => r.json().ok === true,
  });
  await sleep(0.1);
}
