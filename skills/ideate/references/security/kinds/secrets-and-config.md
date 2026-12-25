# Kind: secrets and configuration

A cross-cutting lane: the whole repo, not one door. Never write out a secret's value; name
the file, the line and the variable.

## Checks

1. **Real secrets committed**: keys, tokens, passwords and private keys in source, config,
   fixtures, scripts, docs or example files. A placeholder is not a finding; a value with a
   real provider's shape is.
2. **Secrets sent to the browser**: a server secret under a client-exposed name
   (`NEXT_PUBLIC_`, `VITE_`, `PUBLIC_`), imported into client code, or returned in a response.
3. **Fail-open when unset.** A signature check, a limit, billing or sign-in that is skipped
   or replaced by a default when its variable is missing; a fallback secret in code
   (`process.env.X || "dev-secret"`). Say what an attacker gains if production ever runs
   without the variable, and whether anything stops that.
4. **Secrets in logs, errors and URLs**: tokens printed, put in query strings, or echoed in
   an error body.
5. **Debug and admin paths** left reachable: seed, reset, impersonate, "run migration",
   internal dashboards.
6. **Cross-origin rules** that allow any origin together with credentials.
7. **Build and release**: workflows that hand secrets to code from a fork
   (`pull_request_target`, a checkout of the head with secrets in scope); publish tokens
   wider than one package; a container that runs as root or bakes a secret into an image.
8. **Files on disk** written by the app or its CLI with secrets in them and loose
   permissions.

## What disproves it

The value is a documented test credential for a sandbox; the app refuses to start without
the variable; the path is compiled out of production builds (show where).

## Hardening notes, not findings

Missing security headers, verbose errors with no secret in them, a missing `.env.example`.
