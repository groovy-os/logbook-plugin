# Kind: webhooks, scheduled jobs and outbound requests

## Checks: what comes in

1. **Signature** checked before the body is trusted, over the raw body, with a safe
   comparison, and **required**: not skipped when the secret is unset.
2. **Replay**: a timestamp or event id checked, so an old delivery cannot be sent again.
3. **Which tenant an event applies to** comes from a mapping the app stored (a customer id
   it created), not from a field the sender controls freely.
4. **Scheduled endpoints** (cron): reachable from the internet? Is a secret required, and
   does the endpoint refuse when the secret is unset?
5. **Twice-delivered events** that double an effect (a charge, a credit, an email).

## Checks: what goes out

6. **An address a user supplies** (a webhook receiver, an avatar, an import, a link
   preview) fetched by the server: can it reach internal addresses, cloud metadata
   (`169.254.169.254`), `localhost`, private ranges? Are redirects followed? Is the answer
   shown back to the user?
7. **Secrets sent to a user-chosen address**: an authorisation header or signing secret
   that goes wherever the URL points.
8. **Outbound payloads** carrying more than the receiver's tenant should see.
9. **Email links** that act when clicked (unsubscribe, confirm): is the token guessable, and
   whose settings does it change?

## What disproves it

The address is checked against an allow-list or resolved and refused when private, before
the request and after each redirect; the host platform blocks the scheduled path from
outside (show the config).
