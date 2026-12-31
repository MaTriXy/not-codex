# Website, mail and public repository

Public today: this repository and the website `notcodex.bpro.dev`. Not public: packages, stores, the hosted web app and Connect. `app.notcodex.bpro.dev`, `latest.app.notcodex.bpro.dev`, `nightly.app.notcodex.bpro.dev` and `connect.notcodex.bpro.dev` are reserved names without a service. Add no DNS records for them before a launch decision. For a release, see [Release](./03_release.md).

## Publish the website

The site is static files on Cloudflare Workers. `apps/marketing/wrangler.jsonc` holds the account and the domain. Cloudflare Pages does not work here: it needs a CNAME, and that conflicts with the mail records of the same name.

```sh
vp run --filter @notcodex/marketing verify
npx wrangler deploy --config apps/marketing/wrangler.jsonc
```

Then open every page and check TLS and the headers from `apps/marketing/public/_headers`.

## Mail

Cloudflare Email Routing forwards `security@`, `privacy@`, `legal@` and `support@notcodex.bpro.dev`. There is no catch-all. It only receives: a reply from one of these addresses fails SPF and DKIM until a real sending provider is set up.

DNS records, last checked on 2026-07-24:

- MX: Cloudflare Email Routing.
- SPF: `v=spf1 include:_spf.mx.cloudflare.net ~all`. Keep exactly one SPF record. Merge the entry of a sending provider into it.
- DMARC: `v=DMARC1; p=none; rua=mailto:security@notcodex.bpro.dev; adkim=r; aspf=r; pct=100`

```sh
dig +short MX notcodex.bpro.dev
dig +short TXT notcodex.bpro.dev
dig +short TXT _dmarc.notcodex.bpro.dev
```

DMARC reports arrive at `security@` as compressed XML, without message text. While the policy is `p=none`:

1. Keep the reports for at least 30 days and read them each week.
2. Sort every sender into known, forwarded or unknown. Do not allow an unknown sender only because it is frequent.
3. After you add a sending provider, mail a Gmail account and another account. The received headers must show that DMARC passes.

Make the policy stricter only when every real sender is known and 30 normal days had no unexplained failure. Start with `p=quarantine; pct=10`, raise `pct` in steps, and move to `p=reject` after `quarantine` covered all mail for a while. Keep the report address.

## Public repository

- [ ] Turn on **private vulnerability reporting** in the security settings. It is off. Until then people report by email, and [SECURITY.md](../../SECURITY.md) names the form as a second way.
- [ ] Turn on the ruleset for `main` when CI runs again.
- [ ] Before the first push of an imported pin, run `vp run security:scan-secrets`. It scans our commits only. The upstream test data holds made-up keys, and GitHub can stop a push because of them.
- The review of the legal pages, notices and brand texts ended on 2026-08-08 ([issue 43](https://github.com/MaTriXy/not-codex/issues/43)). Review them again after a change. Text in this repository is not legal advice.
- Packages, updates, the hosted app and Connect each need their own privacy text, terms, tests and a decision before the website offers them.
