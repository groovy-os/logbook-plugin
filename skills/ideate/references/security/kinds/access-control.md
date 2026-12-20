# Kind: access control

The question for every entry point that reads or changes something a person or tenant owns:
**where does the id come from, and where is it checked against the caller?**

## Checks

1. **An id from the request used without the caller's tenant in the query.** A path, query,
   body or tool argument names a record, and the query filters by that id alone. Follow the
   call into the data layer: is the tenant in the `where`, or assumed from an earlier check?
2. **The check and the use are on different things.** The caller's access to a container
   (a workspace, a project, a folder) is checked, then a record inside it, or one from
   another container, is read or changed by its bare id.
3. **A tenant or user id taken from the request** instead of from the session or key.
4. **Roles.** A destructive, billing or team action any member can call; a role checked in
   the page but not in the action behind it.
5. **Second doors.** The same store reached through another door (an API route, a server
   action, a tool endpoint, an export, a search, a feed, a live poll) where one door lacks
   the check. List every door that reaches each store that matters and compare them.
6. **Lists, searches and counts** that forget the filter. Existence leaks: a different
   status, message or timing for "not yours" and "not there".
7. **Batch forms.** An array of ids where only the first is checked, or none.
8. **No guard at all.** In frameworks where each route guards itself, a route, server action
   or page with no check. Server actions are public endpoints whatever page imports them.
9. **Things fetched by key or URL** (files, attachments, exports) without checking the
   record they hang from; signed links that outlive or outreach their purpose.
10. **After a change of standing.** A removed member's key or cached membership still works;
    archived or deleted data is still reachable.

## What disproves it

A guard in a wrapper, proxy or data-layer function on every path to the query; a database
rule (row security) that applies to the role the app connects as. An id being hard to guess
does not disprove it when the id is shown to other users anywhere, but it lowers the grade.

## Where agent-written code goes wrong

A new endpoint copied from a guarded one, with the guard's id swapped for a different one;
a helper whose comment says the caller has already checked; a second implementation of a
read that the first implementation scoped.
