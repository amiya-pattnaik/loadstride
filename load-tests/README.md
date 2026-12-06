# Your application's load tests

Put your application-specific LoadStride scripts here. Start by editing `api.js`:

- Set your target URL and workload in the project-root `.env` file.
- Customize requests, checks, and thresholds in `api.js`.
- Run `npm run test:load` to generate JSON and HTML under a new `reports/api/run-.../` directory.

To run another script you create:

```sh
node bin/loadstride.js run load-tests/checkout.js --report-dir reports/checkout
```

Copy patterns from `starter-kit/` for arrival rates, ramps, and multiple scenarios.
The `tests/` directory verifies the LoadStride tool itself and is run by `npm test`.
This application workspace is excluded from the npm package files.
