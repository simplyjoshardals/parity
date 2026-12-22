# ADR 0019: Hosting and the live demo

Status: Accepted, 22 Dec 2026 (task T0b.13). The author checked the $12 price in DigitalOcean's [pricing calculator](https://www.digitalocean.com/pricing/calculator) the same day.

## Decision

- **Local work and the primary deliverable:** Docker Compose, plus a recording.
- **Live demo:** a paid VPS running the same Compose stack, created only when needed and destroyed afterwards. It is not a permanent link; the recording covers the rest of the time.
- **First choice:** DigitalOcean Basic, 2 GiB, 1 vCPU, $12 a month before any tax and without backups. Resize to 4 GiB ($24) if T13.13 shows memory pressure.
- **Cost by use:** $12 a month is above the author's preferred budget. At $0.018 an hour, 48 hours is under $1 and a week about $3, before tax.
- **Why:** it is a plain VPS with a listed price, an IPv4 address included and no "not available" label.

The demo needs an always-on web app, API and worker, a durable PostgreSQL and one origin with TLS. 2 GiB is an estimate: nothing has been measured. Build images off the server.

## What was checked

Read 22 Dec 2026. Some pages were read as stored copies or search excerpts, so recheck before paying. Prices exclude tax unless stated.

| Claim | Source |
| --- | --- |
| DigitalOcean Basic is $12 (2 GiB, 1 vCPU) and $24 (4 GiB, 2 vCPU) a month, IPv4 included; cards and PayPal are accepted | [Droplet pricing](https://www.digitalocean.com/pricing/droplets) |
| Hetzner marks every cheap CX and CAX plan "not available" (CX23 lists at €5.99 with IPv4) | [Cost-Optimized](https://www.hetzner.com/cloud/cost-optimized/) |
| Hetzner CPX in Helsinki with IPv4: €9.99 (2 GB), €16.99 (4 GB) | [Regular Performance](https://www.hetzner.com/cloud/regular-performance/) |
| Hetzner's June to November limit on new servers is marked resolved (27 Nov) | [Status incident](https://status.hetzner.com/incident/0a75c7ae-3377-41dc-aabe-601063724d24) |
| Hetzner may ask for verification, and its prepayment route needs a card in your own name | [Fraud prevention FAQ](https://docs.hetzner.com/general/security-and-identify/fraud-prevention-faq/) |
| Render free: web services sleep after 15 idle minutes, Postgres expires after 30 days, no free background workers | [Free instances](https://render.com/docs/free) |
| Fly.io free plan: $5 of usage with a card, at most 3 machines. A 512 MB machine is $3.69 and 1 GB is $6.70 a month | [Pricing](https://fly.io/pricing/), [resource pricing](https://fly.io/docs/about/pricing/) |
| Railway: Hobby is $5 minimum; RAM $10 per GB and CPU $20 per vCPU a month, by use | [Pricing](https://docs.railway.com/pricing) |
| Oracle Always Free: Arm VM up to 2 OCPU and 12 GB; may be out of capacity; idle VMs may be reclaimed | [Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm) |

## Alternatives not chosen

- **Hetzner CPX:** the 2 GB price is close to DigitalOcean's, and a borrowed card may fail verification.
- **Oracle Always Free:** the only $0 VPS found. A quiet demo can meet the idle test (CPU, network and memory all under 20% for 7 days). It is the fallback if no card works.
- **Fly.io and Railway:** not a VPS, so the Compose file does not carry over as it is. Four Fly machines would be about $18 a month before volume and data transfer (our estimate).
- **Render free:** cannot run this design.

## Before T13.13

1. Containers for web, API and worker (T13.14). None exist today.
2. A domain name and TLS. The `Caddyfile` is plain HTTP with `auto_https off`. Domain cost was not checked.
3. A firewall that exposes only SSH, 80 and 443. PostgreSQL stays private.
4. New secrets for the server. Never reuse `.env.example` values; set `NODE_ENV=production`.
5. The card owner's agreement to the charges, and a billing alert. Destroy the server when the demo is not needed; powering it off is not enough.

## Not verified

- Whether the chosen region offers the plan.
- That the borrowed card is accepted, and DigitalOcean's rules on using another person's card.
- Tax added to the invoice, and latency from Nigeria.

## Change the decision if

- The card is refused (use Oracle, or keep Compose plus the recording).
- The stack does not fit in 4 GiB, or the cost is more than you will pay.
- Hetzner's CX23 becomes orderable and verification is not a problem.
