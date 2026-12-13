# Vritthi Cloudflare Worker (Free-Tier Edge Cron & Relay)

Runs scheduled discovery across Vritthi's open job workers (`Remotive`, `Himalayas`, `Arbeitnow`, `Jobicy`, `Hacker News Jobs`) every 6 hours on Cloudflare's free Workers tier (`100,000` free requests/day, zero credit card required for Workers Free).

## Deploy in 3 Commands

```bash
cd workers/cloudflare
npx wrangler login
npx wrangler secret put VRITTHI_TOKEN   # paste your VRITTHI_TOKEN
npx wrangler deploy
```

## Endpoints
- `GET /health` — proxies backend `/v1/health` status with strict security headers.
- `POST /trigger` — authenticated (`X-Vritthi-Token` or `Authorization: Bearer <token>`) manual trigger to run discovery immediately.
- `Cron ("0 */6 * * *")` — automatically triggers `/v1/discover/run` with daily UTC `idempotency_key` (`cf_cron_YYYY-MM-DD`).
