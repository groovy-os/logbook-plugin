# Kind: agent and model surfaces

Apps that agents call, and apps that call models.

## Checks

1. **Tool endpoints** (MCP and the like). Each tool is an entry point: its arguments get the
   same access-control checks as any route. A tool added later often skips the scope check
   the first tools had.
2. **Text one party writes and another party's agent reads**: titles, notes, messages, pull
   request text, webhook payloads. Can it carry instructions to the reading agent? What can
   that agent do, with whose credentials? Does the server mark such text as third-party
   content when it returns it?
3. **Run and session tokens** given to agents: scoped to one run or to the whole tenant?
   How long do they live? Where do they travel (environment, URL, logs, artifacts)?
4. **What agents upload** (artifacts, screenshots, HTML, SVG) and how it is served: from the
   app's own origin with a type a browser will run?
5. **Model calls on the server**: user text placed in the instructions; a model's answer
   used to decide access or to run something without a check.
6. **Cost**: an endpoint that starts model or agent work for a caller who is not signed in,
   or with no limit.

## What disproves it

The tool goes through the same guarded function as the route; third-party text is wrapped
and labelled; the token's scope is checked on every use (show where); uploads are served
with a download disposition or from another origin.
