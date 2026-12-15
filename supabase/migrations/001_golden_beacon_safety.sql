-- bibo.run — Server-Side Golden Beacon Privacy, Private Rooms, QR Verification & Safety Schema
-- Run via Supabase SQL Editor or `supabase db push`.
-- Also enable "Anonymous Sign-Ins" under Authentication -> Providers in Supabase Dashboard.

-- 1) Ephemeral authenticated matchmaking sessions (NEVER readable by other clients!)
create table if not exists public.bibo_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  callsign text not null,
  status text not null default 'searching', -- searching | pending_consent | matched
  squad_id text,
  squad_size integer not null default 1,
  last_fix_lat double precision,
  last_fix_lng double precision,
  last_fix_accuracy double precision,
  last_fix_at timestamptz,
  suspicious_until timestamptz,
  invite_count_5m integer not null default 0,
  invite_window_start timestamptz not null default now(),
  detour_at timestamptz,
  skipped_ids jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null default (now() + interval '20 minutes'),
  updated_at timestamptz not null default now()
);

-- 2) Verified Public Golden Beacon Meetups (strictly verified OSM public places + QR handshake!)
create table if not exists public.bibo_beacons (
  beacon_id text primary key,
  room_topic text not null unique,
  landmark_name text not null,
  landmark_kind text not null,
  osm_id text not null,
  beacon_lat double precision not null,
  beacon_lng double precision not null,
  status text not null default 'pending_consent', -- pending_consent | active | completed | expired | cancelled
  member_ids uuid[] not null default '{}',
  consented_ids uuid[] not null default '{}',
  arrived_ids uuid[] not null default '{}',
  handshake_codes jsonb not null default '{}'::jsonb, -- { "<user_id>": "B7K4M9" }
  verified_physical_ids uuid[] not null default '{}',
  consent_expires_at timestamptz not null default (now() + interval '35 seconds'),
  expires_at timestamptz not null default (now() + interval '20 minutes'),
  created_at timestamptz not null default now()
);

-- 3) Server-enforced permanent blocklist & abuse reports
create table if not exists public.bibo_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

create table if not exists public.bibo_reports (
  id bigint generated always as identity primary key,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reported_id uuid not null references auth.users(id) on delete cascade,
  beacon_id text,
  reason text not null,
  created_at timestamptz not null default now()
);

-- 4) Server-verified meetup reward ledger (prevents client-side reward forgery!)
create table if not exists public.bibo_verified_meetups (
  id bigint generated always as identity primary key,
  beacon_id text not null references public.bibo_beacons(beacon_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  verified_via text not null, -- 'qr_code' | 'dual_gps_beacon'
  created_at timestamptz not null default now(),
  unique (beacon_id, user_id)
);

-- Lock down ALL tables from direct client reads/writes: ONLY the Edge Function (service_role) touches them!
alter table public.bibo_sessions enable row level security;
alter table public.bibo_beacons enable row level security;
alter table public.bibo_blocks enable row level security;
alter table public.bibo_reports enable row level security;
alter table public.bibo_verified_meetups enable row level security;

-- 5) Supabase Realtime Private Channel Authorization Policy
-- Only authenticated members listed in bibo_beacons.member_ids may subscribe/broadcast on private beacon rooms!
drop policy if exists "bibo_private_beacon_rooms_read" on realtime.messages;
create policy "bibo_private_beacon_rooms_read"
on realtime.messages
for select
to authenticated
using (
  exists (
    select 1
    from public.bibo_beacons b
    where b.room_topic = realtime.topic()
      and b.status in ('active', 'completed')
      and b.expires_at > now()
      and auth.uid() = any(b.member_ids)
  )
);

drop policy if exists "bibo_private_beacon_rooms_write" on realtime.messages;
create policy "bibo_private_beacon_rooms_write"
on realtime.messages
for insert
to authenticated
with check (
  exists (
    select 1
    from public.bibo_beacons b
    where b.room_topic = realtime.topic()
      and b.status in ('active', 'completed')
      and b.expires_at > now()
      and auth.uid() = any(b.member_ids)
  )
);
