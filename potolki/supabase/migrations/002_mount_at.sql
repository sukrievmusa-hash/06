-- Дата и время монтажа (вкладка «🔧 Монтаж назначен»). Статусы не меняются.
alter table public.potolki_leads add column if not exists mount_at timestamptz;
alter table public.potolki_leads add column if not exists mount_team smallint check (mount_team between 1 and 6);
alter table public.potolki_leads add column if not exists source text; -- 'сарафан' = добавлен вручную
-- CRM бригад: у каждой бригады свой код (страница brigada.html, функция potolki-team)
create table if not exists public.potolki_teams (id smallint primary key check (id between 1 and 6), name text not null, code text not null unique, updated_at timestamptz default now());
alter table public.potolki_teams enable row level security;
alter table public.potolki_leads add column if not exists mount_done_at timestamptz;
alter table public.potolki_leads add column if not exists crew_status text, add column if not exists crew_note text, add column if not exists crew_at timestamptz; -- статусы бригады: выехал/на месте/задерживается/проблема
alter table public.potolki_leads add column if not exists mount_dur smallint;
alter table public.potolki_teams add column if not exists phone text;
