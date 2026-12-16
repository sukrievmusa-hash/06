-- Дата и время монтажа (вкладка «🔧 Монтаж назначен»). Статусы не меняются.
alter table public.potolki_leads add column if not exists mount_at timestamptz;
