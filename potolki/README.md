# CRM натяжных потолков с ИИ-менеджером в Telegram

Клиент пишет боту в Telegram. ИИ-менеджер (Claude) вежливо узнаёт три главных вещи:

1. **Когда** нужен монтаж
2. **Какой объём** — площадь потолков
3. **На какой стадии** ремонт

Потом спрашивает имя и район, сам выбирает сметчика по району и отправляет ему заявку в Telegram с кнопкой «Принял». Вся переписка и заявки видны в CRM-странице: кто писал, когда, что ответил бот.

## Как устроено

```
Клиент в Telegram ──webhook──▶ Supabase Edge Function `potolki-bot`
                                 ├─ ИИ-агент (Claude, ключ берётся у ИИ-менеджера Jazylam)
                                 ├─ таблицы potolki_leads / potolki_messages / potolki_estimators
                                 └─ сообщение сметчику в Telegram
CRM (potolki/index.html, GitHub Pages) ──POST + код доступа──▶ та же функция
```

| Файл | Что это |
|---|---|
| `index.html` | CRM: заявки, переписка, проверка бота, настройки. Работает с телефона. |
| `supabase/functions/potolki-bot/index.ts` | Бот и API для CRM |
| `supabase/migrations/001_potolki.sql` | Таблицы |

Данные лежат в Supabase-проекте `kezek-booking` (там же, где Jazylam), в отдельных таблицах `potolki_*`, закрытых RLS.

## Запуск

1. Откройте CRM, введите код доступа.
2. «Настройки» → Telegram-бот: создайте бота у [@BotFather](https://t.me/BotFather) (`/newbot`), вставьте токен, нажмите «Подключить».
3. Там же у каждого сметчика есть ссылка: сметчик открывает её и жмёт «Старт», после этого заявки его районов приходят ему.
4. «Уведомления руководителю» — ссылка, чтобы копии всех заявок приходили вам.
5. «Проверить бота» — можно поговорить с ИИ-менеджером прямо в CRM, без Telegram.

## Позже: WhatsApp

Логика бота не зависит от мессенджера. Для WhatsApp добавляется ещё один вход в ту же функцию: Green API или WhatsApp Cloud API присылают сообщение, бот отвечает тем же агентом, заявки попадают в ту же CRM.

## Деплой функции

```
supabase functions deploy potolki-bot --no-verify-jwt --project-ref qvguiecmgleynqorexcs
```

## Адреса

- CRM: https://sukrievmusa-hash.github.io/06/potolki/
- Демо для презентации (симулятор WhatsApp, примерные данные): https://sukrievmusa-hash.github.io/06/potolki/demo.html
