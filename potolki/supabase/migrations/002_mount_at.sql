-- Дата и время монтажа (вкладка «🔧 Монтаж назначен»). Статусы не меняются.
alter table public.potolki_leads add column if not exists mount_at timestamptz;
alter table public.potolki_leads add column if not exists mount_team smallint check (mount_team between 1 and 6);
alter table public.potolki_leads add column if not exists source text; -- 'сарафан' = добавлен вручную
