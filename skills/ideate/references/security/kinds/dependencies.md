# Kind: dependencies and build

A cross-cutting lane. A model reading manifests cannot know which versions have published
flaws; that is a job for the ecosystem's own audit command, run as a harness gate. This
lane looks for what a reading can show.

## Checks

1. **No lockfile**, or a lockfile that is not committed, so installs drift.
2. **Dependencies from a URL, a git branch or a tarball** that can change under the repo.
3. **Names that look invented or misspelt**: a package that resembles a well-known one, or
   that nothing in the code imports. Mark these `unclear`; settling them needs the registry.
4. **Install and build scripts** that fetch and run remote code (`curl | sh`,
   `postinstall` downloading binaries).
5. **Published packages** from this repo (a CLI, an SDK): does the published file list
   include anything it should not; is the publish step guarded?
6. **CI actions** not pinned to a commit while holding write tokens or secrets.
7. **Development tools reachable in production**: a dev server, a debug endpoint, source
   maps with server code.

## Offer, do not run

Recommend the ecosystem's audit command (`npm audit`, `pnpm audit`, `pip-audit`,
`cargo audit`) and a secret scanner as gates in the repo's harness. Do not run them in a
read-only audit unless the director's brief says the network may be used.
