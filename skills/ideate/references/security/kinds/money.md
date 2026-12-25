# Kind: money and paid limits

## Checks

1. **Prices, amounts or plans taken from the browser** instead of from the server's own
   list.
2. **Who gets the plan.** The payment event names a customer; the app maps it to a tenant.
   Can a caller make a payment for their own account unlock someone else's, or attach their
   tenant to another's customer?
3. **Paid features checked on the server, at every door.** A limit enforced in the web app
   but not in the API or the tool endpoint is not enforced.
4. **Limits that can be raced**: count, then insert, with nothing holding the count.
5. **Fail-open billing**: with the payment key unset, is everything free and unlimited, and
   could production run that way unnoticed?
6. **Portal and invoice links** created for a tenant the caller does not administer.
7. **Leaving**: cancelling, downgrading or removing members leaves paid access in place.

## What disproves it

The amount is looked up server-side from a price id on an allow-list; the entitlement is
read from the app's own record at each paid action; a transaction or constraint holds the
limit.
