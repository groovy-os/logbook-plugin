# Stack notes

The few checks each common piece needs, beyond the kinds. Read only the sections that match
the repo's manifests. These describe how the pieces usually behave; **read the installed
version's own docs before asserting a framework's behaviour**, because conventions move
between versions (a repo may say so in its `CLAUDE.md` or `AGENTS.md`).

## Next.js (App Router)

- Every route handler, page and server action guards itself unless a proxy or middleware
  provably covers its path. Read the matcher, then list what it does not match.
- A server action is a public endpoint. Anyone can call it with any arguments, whatever
  page it is imported into and whatever the form shows.
- A value passed from a server component to a client component is sent to the browser.
- Environment variables with the public prefix are in the bundle.
- Responses for signed-in users must not be cached for everyone: check caching directives
  on pages and routes that read per-user data.

## A hosted sign-in provider (Clerk, Auth0, Supabase Auth and the like)

- The tenant comes from the verified session, never from a field in the request.
- The provider's webhooks are verified with its signing secret over the raw body.
- Membership cached in the app is refreshed or checked when it matters (removal, role
  change), and the app fails closed when the provider cannot be reached.

## Supabase

- Row security is on for every table the browser key can reach, **and each policy is
  correct**: a policy of `true`, or one that checks `auth.uid()` on the wrong column, is the
  same as none. Read every policy.
- The service-role key never reaches the browser or a client bundle.
- Storage buckets: public or private, and the policies on private ones.

## An ORM over Postgres (Drizzle, Prisma)

- With no row security, every query that touches tenant data carries the tenant in its
  `where`. Look for helpers that take an id alone.
- Raw SQL escape hatches with interpolated values.
- A transaction's connection is the one used inside it.

## Stripe

- Webhooks are verified with the endpoint secret over the raw body; the handler is safe to
  run twice.
- Prices come from the server's list. The tenant that gets the plan comes from the app's own
  customer mapping.
- Checkout and portal sessions are created only for a tenant the caller administers.

## Vercel and similar hosts

- Scheduled paths are public URLs. They need a secret, and must refuse when it is unset.
- Preview deployments run the branch's code with whatever environment they are given: do
  previews hold production secrets or reach the production database?
- Blob and object stores: public or private, and who can list.
- Migrations or scripts that run during a build run with build-time secrets.

## Email providers

- Links that act when clicked carry a token that cannot be guessed and names one person.
- With the provider's key unset, does the app report mail as sent?
