// Your application load test. Customize requests, checks, and thresholds here.
// Configure the target URL and workload in .env, or override them with CLI flags.
export const options = {
  vus: 5,
  duration: '10s',
  thresholds: {
    http_req_duration: ['p(99)<500'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate==1'],
    dropped_iterations: ['count==0'],
  },
};

export default async function ({ http, check }) {
  const response = await http.get(process.env.TARGET_URL ?? 'http://127.0.0.1:3000');
  check(response, { 'status is 200': r => r.status === 200 && !r.error });
}
