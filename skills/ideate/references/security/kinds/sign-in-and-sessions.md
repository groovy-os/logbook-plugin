# Kind: sign-in and sessions

How a caller proves who they are, and how that proof is issued, kept and withdrawn.

## Checks

1. **Tokens and keys.** Enough randomness; stored hashed, not readable back; shown once;
   an expiry; a way to revoke that every door honours; a scope no wider than its use (one
   workspace, one job) rather than everything the person can reach.
2. **Comparing secrets** with a plain `===` where timing matters; comparing only a prefix.
3. **Browser hand-offs** (OAuth, device and CLI sign-in, "connect this app"): the return
   address is checked against an allow-list, not a prefix or a substring; `state` and PKCE
   are checked; a code works once, briefly, for the client it was issued to.
4. **Device and code flows.** Can someone start a flow and get a victim to approve it? Does
   the approval page say plainly what is being approved, for which device? Are codes
   guessable, and are attempts limited?
5. **Links that grant something** (invites, resets, magic links, unsubscribe): single use,
   an expiry, tied to the address or account they were sent to.
6. **Accounts joined by an unverified email**, or membership granted by matching a domain.
7. **Return-to parameters** after sign-in that accept any address (open redirect).
8. **Sessions.** Cookie flags where the app sets its own; a session that survives a
   password or membership change; a cached "who is in this org" used after removal.
9. **Signed tokens** verified with the right key and algorithm, with audience, issuer and
   expiry checked.
10. **Attempts** on code, key or password checks with no limit.

## What disproves it

The sign-in provider does it and the app does not override it (say which provider and which
setting); the value is compared after hashing; the flow's code is bound to the client that
began it.
