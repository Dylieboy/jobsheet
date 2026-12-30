# Supabase Job Card storage

The schema and server-side RPC functions are defined in `migrations/20261230190000_job_cards.sql`.
The migration was applied to the new Supabase project; it preserves each complete Job Card payload as JSONB.

## Vercel environment variables

Configure these as server-side Vercel environment variables only:

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SECRET_KEY`: a Supabase secret API key. Never expose it in frontend code, `NEXT_PUBLIC_*` variables, or chat.
- `JOB_STORAGE_PROVIDER`: leave unset or set to `redis` until the copy is verified; use `supabase` only for the deliberate cutover.
- `ENABLE_REDIS_TO_SUPABASE_MIGRATION`: set to `true` only temporarily when running the one-time import.

The existing Redis variables must remain configured during the import and rollback window.

## Safe production copy

1. Confirm the Production Job Card dashboard has no local-only or save-failed drafts.
2. Deploy the migration endpoint with the Supabase variables configured, while `JOB_STORAGE_PROVIDER` remains `redis`.
3. Temporarily enable `ENABLE_REDIS_TO_SUPABASE_MIGRATION`, then make an authenticated `POST` request to `/api/migrate` with JSON body `{"confirm":"copy-production-redis"}`.
4. Confirm the returned record count, then verify `public.job_cards` and `public.job_store_migrations` in Supabase.
5. Remove `ENABLE_REDIS_TO_SUPABASE_MIGRATION`. Keep Redis unchanged as the rollback source.
6. Test draft creation, edits, reload/reopen, invoice reservation, and submission against Supabase before changing `JOB_STORAGE_PROVIDER` to `supabase`.

The import refuses a non-empty destination and never deletes Redis data. Do not run it against Preview; the endpoint intentionally reads the Production Redis key. If Supabase has already accepted new writes, switching back to Redis alone would not copy those newer writes.
