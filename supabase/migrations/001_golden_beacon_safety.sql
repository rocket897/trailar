-- bibo.run — Server-Side Golden Beacon Safety, Privacy & Anti-Abuse Schema
-- Enforces privacy, blocklists, rate limits, and auto-expiring beacons independently of client devices.

-- Ephemeral matchmaking sessions (NEVER readable directly by other clients!)
create table if not exists public.bibo_sessions (
  session_id text primary key,
  callsign text not null,
  coarse_lat double precision,
  coarse_lng double precision,
  status text not null default 'searching', -- searching | pending_consent | matched
  last_fix_lat double precision,
  last_fix_lng double precision,
  last_fix_at timestamptz,
  suspicious_until timestamptz,
  invite_count_5m integer not null default 0,
  invite_window_start timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '20 minutes'),
  updated_at timestamptz not null default now()
);

-- Shared public Golden Beacon meetups (only beacon coordinates + coarse bands are ever returned!)
create table if not exists public.bibo_beacons (
  beacon_id text primary key,
  landmark_name text not null,
  landmark_kind text not null default 'plaza',
  beacon_lat double precision not null,
  beacon_lng double precision not null,
  member_ids text[] not null default '{}',
  consented_ids text[] not null default '{}',
  arrived_ids text[] not null default '{}',
  expires_at timestamptz not null default (now() + interval '20 minutes'),
  created_at timestamptz not null default now()
);

-- Persistent server-side blocks & safety reports
create table if not exists public.bibo_blocks (
  blocker_id text not null,
  blocked_id text not null,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

create table if not exists public.bibo_reports (
  id bigint generated always as identity primary key,
  reporter_id text not null,
  reported_id text not null,
  beacon_id text,
  reason text not null,
  created_at timestamptz not null default now()
);

-- Lock down direct client table reads/writes: ONLY Edge Functions using service_role access GPS & blocks!
alter table public.bibo_sessions enable row level security;
alter table public.bibo_beacons enable row level security;
alter table public.bibo_blocks enable row level security;
alter table public.bibo_reports enable row level security;
