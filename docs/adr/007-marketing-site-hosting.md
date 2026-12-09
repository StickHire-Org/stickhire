# ADR 007: Marketing site hosting (deferred)

- Status: Deferred
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO

## Context

The marketing site (Home, How it works, Contact) is static: no database, no forms, no cookies. It is built in the same Next.js app as the product, as separate routes. The design pack says hosting is not decided and the site must run locally only for now.

## Decision

Not decided yet. The site runs locally only and is not deployed.

What is known so far:

- It builds as static pages, so it can be hosted with the product (AWS London, ADR 001) or on its own on any static host.
- Keeping it in this app means the product's security headers and review apply to it, and there is one codebase to maintain. Splitting it out later is a matter of moving `src/app/(marketing)` and `src/marketing` into their own project.
- Before deploying, decide: the domain, whether the site should be indexed by search engines (it currently inherits no robots rule of its own), and confirm `hello@stickhire.com` and the photo credits.

## To decide before launch

1. Same deployment as the product, or a separate static host.
2. The domain and the contact address.
