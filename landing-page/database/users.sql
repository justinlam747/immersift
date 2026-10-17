-- Target project: vfrlfzmzvgwerqtjavzn. Run once in the Supabase SQL Editor.
-- This is a waitlist/profile table, separate from Supabase's auth.users.
-- Do not use IF NOT EXISTS: an existing table needs inspection before changes.
begin;

create table public.users (
  id uuid primary key default gen_random_uuid(),
  user_login varchar(60),
  user_email text not null unique,
  user_url text,
  user_registered timestamptz not null default now(),
  user_status integer not null default 0,
  display_name varchar(250),
  consent_version text not null,
  verified_at timestamptz,
  constraint users_email_normalized check (
    user_email = lower(btrim(user_email)) and length(user_email) between 3 and 254
  )
);

alter table public.users enable row level security;
revoke all on table public.users from public, anon, authenticated, service_role;
grant select, insert on table public.users to service_role;

comment on table public.users is
  'Private Immersive waitlist. No public policies. Passwords and tokens belong in Supabase Auth. verified_at stays null until email ownership is confirmed.';

commit;
