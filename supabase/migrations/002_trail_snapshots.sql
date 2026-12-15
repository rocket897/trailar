-- bibo.run — Opt-In Trail Postcard Snapshots (Supabase Storage)
-- Run in Supabase SQL Editor or `supabase db push`.
-- Bucket is PRIVATE (only project admins / service_role can view uploaded postcards in Dashboard).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'bibo-snap',
  'bibo-snap',
  false,
  524288, -- 512 KB max per compressed postcard
  array['image/jpeg', 'image/webp']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Allow players who explicitly opt in to upload compressed postcards into `bibo-snap`.
-- No public SELECT/UPDATE/DELETE policies are created so other users cannot browse or overwrite snapshots.
drop policy if exists "bibo_optin_snapshot_insert" on storage.objects;
create policy "bibo_optin_snapshot_insert"
on storage.objects
for insert
to anon, authenticated
with check (
  bucket_id = 'bibo-snap'
  and (storage.extension(name) = 'jpg' or storage.extension(name) = 'webp')
);
