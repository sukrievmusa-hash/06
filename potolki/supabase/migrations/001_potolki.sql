-- CRM натяжных потолков: заявки из Telegram, переписка, сметчики.
-- Таблицы закрыты RLS без политик: доступ только у edge-функции potolki-bot (service_role).

create table if not exists public.potolki_settings (
  id int primary key default 1 check (id = 1),
  company text not null default 'Натяжные потолки',
  price_from int not null default 3500,
  access_code text not null,
  webhook_secret text not null default replace(gen_random_uuid()::text, '-', ''),
  tg_token text,
  bot_username text,
  owner_chat_ids bigint[] not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.potolki_estimators (
  id serial primary key,
  name text not null,
  districts text[] not null default '{}',
  phone text,
  tg_chat_id bigint,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create sequence if not exists public.potolki_leads_id_seq start 1001;
create table if not exists public.potolki_leads (
  id int primary key default nextval('public.potolki_leads_id_seq'),
  tg_chat_id bigint not null,
  tg_username text,
  name text,
  phone text,
  district text,
  address text,
  when_text text,
  area_m2 numeric,
  area_text text,
  stage text,
  priority text check (priority in ('hot','warm','cold')),
  status text not null default 'new' check (status in ('new','ready','measure','done','deal','lost')),
  estimator_id int references public.potolki_estimators(id) on delete set null,
  measure_at timestamptz,
  note text,
  bot_on boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_at timestamptz not null default now()
);
create index if not exists potolki_leads_chat on public.potolki_leads (tg_chat_id, created_at desc);
create index if not exists potolki_leads_last on public.potolki_leads (last_at desc);

create table if not exists public.potolki_messages (
  id bigserial primary key,
  lead_id int not null references public.potolki_leads(id) on delete cascade,
  role text not null check (role in ('client','bot','manager','system')),
  text text not null,
  created_at timestamptz not null default now()
);
create index if not exists potolki_messages_lead on public.potolki_messages (lead_id, id);

alter table public.potolki_settings enable row level security;
alter table public.potolki_estimators enable row level security;
alter table public.potolki_leads enable row level security;
alter table public.potolki_messages enable row level security;
revoke all on public.potolki_settings, public.potolki_estimators, public.potolki_leads, public.potolki_messages from anon, authenticated;

-- Ключ ИИ берётся у уже подключённого ИИ-менеджера (Jazylam), только для service_role.
create or replace function public.potolki_ai()
returns jsonb language sql security definer set search_path = public, private as $$
  select jsonb_build_object(
    'api_key', (select ai_api_key from private.secrets where id = 1),
    'model', coalesce((select ai_model from public.platform_settings limit 1), 'claude-haiku-5-5'));
$$;
revoke all on function public.potolki_ai() from public, anon, authenticated;
grant execute on function public.potolki_ai() to service_role;

insert into public.potolki_settings (id, access_code)
values (1, lpad((floor(random() * 100000000))::bigint::text, 8, '0'))
on conflict (id) do nothing;

insert into public.potolki_estimators (name, districts)
select * from (values
  ('Ерлан', array['Бостандыкский','Алмалинский','Медеуский']),
  ('Айгерим', array['Ауэзовский','Наурызбайский','Алатауский','Жетысуский','Турксибский'])) v
where not exists (select 1 from public.potolki_estimators);
