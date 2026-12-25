# Kind: files, storage and caches

## Checks

1. **Uploads**: type and size checked on the server; the stored name not taken from the
   caller; not served from the app's origin with a type a browser will run.
2. **Public or private.** Is the bucket or blob store public? Are object addresses
   guessable or listed anywhere another tenant can see?
3. **Download and export routes** check the record the file hangs from, and an export holds
   only the caller's tenant's rows.
4. **Signed links**: scope and expiry no wider than needed.
5. **Caches** keyed without the tenant or the user, so one caller is served another's
   answer; a private response marked cacheable by a shared cache or CDN.
6. **Local files** an app or CLI keeps (offline copies, config) holding other accounts'
   data after sign-out, or readable by other users of the machine.

## What disproves it

The store is private and every read goes through a guarded route; the cache key includes
the tenant; the response is marked private.
