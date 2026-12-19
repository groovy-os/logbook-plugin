# Kind: untrusted input

Text or structure from a caller that reaches a place where it is interpreted.

## Checks

1. **Queries built from strings**: raw SQL with interpolation, an ORM's raw escape hatch,
   a column or sort name taken from the request.
2. **Whole bodies written to a record** (mass assignment): the caller sets a field they
   should not (a role, a tenant id, a price, a status, an owner) because the body is spread
   into an insert or update.
3. **Commands and paths**: input in a shell command; a file name from input joined into a
   path (`../`), on the server or in a CLI that writes files.
4. **HTML**: user text rendered as HTML (`dangerouslySetInnerHTML`, markdown turned to HTML
   without cleaning); a link or image address from a user that may be `javascript:` or
   `data:`.
5. **Redirects** to an address from the request.
6. **Addresses the server fetches** from input: see `webhooks-and-outbound`.
7. **Email**: a recipient, subject or header built from input.
8. **Parsers**: archives, images or documents from users opened on the server.

## What disproves it

The value is validated against a fixed list before use; the driver sends it as a parameter,
not as text; the framework escapes it at render and nothing opts out; the output is served
from a separate origin.

## Hardening notes, not findings

No size limit on a body; a slow regular expression with no way for an attacker to gain from
it beyond delay.
