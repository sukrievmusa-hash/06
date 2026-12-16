// Вход для вебхука Green API. Метки сотрудников («#горячий 15.12») разбирает здесь и удаляет из чата,
// всё остальное пересылает основному боту potolki-bot (?wa=1) без изменений.
import { createClient } from "npm:@supabase/supabase-js@2";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const TAGS: Record<string, "hot" | "remind" | "info"> = { "горяч": "hot", "hot": "hot", "напомн": "remind", "remind": "remind", "интерес": "info", "info": "info" };
const TAG_NAME = { hot: "Горячие", remind: "Напомнить", info: "Просто интересуются" } as const;
type Tag = { temp: "hot" | "remind" | "info"; date: string | null };
function parseTag(tx: string): Tag | null {
  const m = tx.trim().toLowerCase().match(/^#\s*([a-zа-яё]+)\s*(.*)$/i);
  if (!m) return null;
  const key = Object.keys(TAGS).find((k) => m[1].startsWith(k));
  if (!key) return null;
  const now = new Date(Date.now() + 5 * 3600_000), iso = (d: Date) => d.toISOString().slice(0, 10);
  const rest = m[2].trim();
  let date: string | null = null;
  const plus = (n: number) => iso(new Date(now.getTime() + n * 864e5));
  const dm = rest.match(/(\d{1,2})[.\/](\d{1,2})(?:[.\/](\d{2,4}))?/);
  if (dm) {
    let y = dm[3] ? +dm[3] : now.getUTCFullYear(); if (y < 100) y += 2000;
    let d = new Date(Date.UTC(y, +dm[2] - 1, +dm[1]));
    if (!dm[3] && iso(d) < iso(now)) d = new Date(Date.UTC(y + 1, +dm[2] - 1, +dm[1]));
    if (d.getUTCMonth() === +dm[2] - 1) date = iso(d);
  } else if (/послезавтра/.test(rest)) date = plus(2);
  else if (/завтра/.test(rest)) date = plus(1);
  else if (/сегодня/.test(rest)) date = plus(0);
  else { const n = rest.match(/через\s+(\d{1,3})\s*(дн|день|нед)/); if (n) date = plus(+n[1] * (n[2] === "нед" ? 7 : 1)); }
  return { temp: TAGS[key], date };
}
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map((x) => x.replace(/\D/g, "")).filter((x) => x.length >= 10).map((x) => x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x);
async function addMsg(lead: number, role: string, text: string) {
  await sb.from("potolki_messages").insert({ lead_id: lead, role, text });
  await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", lead);
}
async function applyTag(s: any, chatId: string, idMessage: string | undefined, tag: Tag) {
  const { data: ex } = await sb.from("potolki_leads").select("*").eq("wa_chat", chatId).order("created_at", { ascending: false }).limit(1);
  let l = ex?.[0] && !["deal", "lost"].includes(ex[0].status) ? ex[0] : null;
  if (!l) {
    const { data: nl } = await sb.from("potolki_leads").insert({ tg_chat_id: 0, wa_chat: chatId, phone: "+" + chatId.replace("@c.us", ""), bot_on: false }).select("*").single();
    l = nl;
  }
  const patch: Record<string, unknown> = { temp: tag.temp, updated_at: new Date().toISOString() };
  if (tag.date) patch.next_at = tag.date;
  await sb.from("potolki_leads").update(patch).eq("id", l.id);
  const dtxt = tag.date ? `, дата ${new Date(tag.date + "T12:00:00").toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}` : "";
  await addMsg(l.id, "system", `Сотрудник поставил метку из WhatsApp: ${TAG_NAME[tag.temp]}${dtxt}`);
  if (idMessage) {
    try {
      const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
      const r = await fetch(`${base}/deleteMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, idMessage }) });
      if (!r.ok) throw new Error("Green API " + r.status);
    } catch (e) { console.error("tag delete", e); await addMsg(l.id, "system", "Не удалось удалить метку из чата, удалите её вручную"); }
  }
}
// Расшифровка голосового клиента: Whisper иногда обрезает казахскую речь до пары слов. Если слов заметно меньше, чем секунд, пробуем другие настройки и берём более полный текст.
async function sttVoice(key: string, url: string, leadId: number | null): Promise<string | null> {
  const a = await fetch(url);
  if (!a.ok) return null;
  const buf = await a.arrayBuffer();
  if (buf.byteLength > 24 * 1024 * 1024) return null;
  const run = async (model: string, lang?: string) => {
    const fd = new FormData();
    fd.append("file", new Blob([buf], { type: "audio/ogg" }), "voice.ogg");
    fd.append("model", model);
    fd.append("response_format", "verbose_json");
    if (lang) fd.append("language", lang);
    const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Groq " + r.status);
    await sb.from("potolki_usage").insert({ lead_id: leadId, input_tokens: 0, output_tokens: 0, audio_sec: Math.max(10, Math.ceil(Number(j.duration) || 10)) });
    return { text: String(j.text || "").trim(), dur: Number(j.duration) || 0, lang: String(j.language || "").toLowerCase() };
  };
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  let best = await run("whisper-large-v3-turbo");
  // казахскую речь точнее распознаёт полная модель large-v3 с явным языком kk; турбо часто выдаёт набор слогов или обрезает текст
  if (!/^(ru|russian|en|english)$/.test(best.lang)) {
    try { const x = await run("whisper-large-v3", "kk"); if (words(x.text) >= words(best.text) * 0.7 || words(best.text) < best.dur * 0.8) best = x; } catch (e) { console.error("stt kk", e); }
  }
  if (best.dur >= 8 && words(best.text) < best.dur * 0.8) {
    try { const x = await run("whisper-large-v3-turbo", "kk"); if (words(x.text) > words(best.text)) best = x; } catch (e) { console.error("stt retry", e); }
  }
  return best.text || null;
}
Deno.serve(async (req) => {
  let raw = await req.text();
  try {
    const { data: s } = await sb.from("potolki_settings").select("webhook_secret,wa_id,wa_token,wa_api,wa_only,stt_key").eq("id", 1).single();
    const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!s || auth !== s.webhook_secret || !s.wa_id) return new Response(JSON.stringify({ ok: false }), { status: 401 });
    const u = JSON.parse(raw);
    const chatId: string = u?.senderData?.chatId || "";
    // включить уведомления о звонках в Green API (один раз, вызывается владельцем через потолки-вебхук-секрет)
    if (u.setup_calls) {
      const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
      const r = await fetch(`${base}/setSettings/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ incomingCallWebhook: "yes", outgoingCallWebhook: "yes" }) });
      return new Response(JSON.stringify({ ok: r.ok, status: r.status, body: (await r.text()).slice(0, 200) }), { headers: { "Content-Type": "application/json" } });
    }
    // звонки WhatsApp: одна строка «📞 …» в переписке клиента (пузырёк в чате CRM), бота не трогаем
    if (u.typeWebhook === "incomingCall" || u.typeWebhook === "outgoingCall") {
      const ch = String(u.from || "");
      const out = u.typeWebhook === "outgoingCall", st = String(u.status || "");
      if (ch.endsWith("@c.us") && st !== "offer" && st !== "invalid") {
        const { data: ld } = await sb.from("potolki_leads").select("id").eq("wa_chat", ch).order("created_at", { ascending: false }).limit(1);
        if (ld?.[0]) {
          const kind = u.isVideo ? "Видеозвонок" : "Звонок";
          const dur = Number(u.duration) || 0, mm = Math.floor(dur / 60), ss = dur % 60;
          const durTxt = dur > 0 ? ` · ${mm > 0 ? mm + " мин " : ""}${ss} с` : "";
          const text = out
            ? (st === "pickUp" ? `📞 Исходящий ${kind.toLowerCase()} WhatsApp${durTxt}` : `📞 Исходящий ${kind.toLowerCase()} WhatsApp · без ответа`)
            : (st === "pickUp" ? `📞 Входящий ${kind.toLowerCase()} WhatsApp · принят` : st === "declined" ? `📞 Входящий ${kind.toLowerCase()} WhatsApp · отклонён` : `📞 Пропущенный ${kind.toLowerCase()} WhatsApp`);
          const ts = Number(u.timestamp), row: Record<string, unknown> = { lead_id: ld[0].id, role: "system", text };
          if (ts > 1e9) row.created_at = new Date(ts * 1000).toISOString();
          await sb.from("potolki_messages").insert(row);
        }
      }
      return new Response(JSON.stringify({ ok: true, call: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (u.typeWebhook === "outgoingMessageStatus") {
      // статусы доставки: sent / delivered / read — одна служебная строка на чат и статус (галочки в CRM)
      const st = String(u.status || ""), ch = String(u.chatId || "");
      if (["sent", "delivered", "read"].includes(st) && ch.endsWith("@c.us")) {
        const { data: ld } = await sb.from("potolki_leads").select("id").eq("wa_chat", ch).order("created_at", { ascending: false }).limit(1);
        if (ld?.[0]) {
          const text = "ticks:" + st, now = new Date().toISOString();
          const { data: ex } = await sb.from("potolki_messages").select("id").eq("lead_id", ld[0].id).eq("role", "system").eq("text", text).limit(1);
          if (ex?.[0]) await sb.from("potolki_messages").update({ created_at: now }).eq("id", ex[0].id);
          else await sb.from("potolki_messages").insert({ lead_id: ld[0].id, role: "system", text });
        }
      }
      return new Response(JSON.stringify({ ok: true, status: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (u.typeWebhook === "incomingMessageReceived" && chatId.endsWith("@c.us")) {
      // ответ сметчика на вопрос бота: первый ответ уходит клиенту (potolki-ask)
      const m = u.messageData;
      const tx = String(m?.textMessageData?.textMessage || m?.extendedTextMessageData?.text || "").trim();
      const fm = m?.fileMessageData;
      const file = fm?.downloadUrl ? { url: String(fm.downloadUrl), kind: String(m.typeMessage || ""), caption: String(fm.caption || "") } : undefined;
      if (m?.typeMessage === "audioMessage" && fm?.downloadUrl && !tx && s.stt_key) {
        const only = waOnly(s.wa_only), num = chatId.replace("@c.us", "");
        if (!(only.length > 0 && !only.includes(num))) { // в тихом режиме голосовые не расшифровываем
          try {
            const { data: ld } = await sb.from("potolki_leads").select("id").eq("wa_chat", chatId).order("created_at", { ascending: false }).limit(1);
            const t = await sttVoice(s.stt_key, String(fm.downloadUrl), ld?.[0]?.id ?? null);
            if (t) { u.messageData.textMessageData = { textMessage: t }; raw = JSON.stringify(u); }
          } catch (e) { console.error("wa-stt", e); }
        }
      }
      if (tx || file) {
        const ar = await fetch(`${URL_}/functions/v1/potolki-ask`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: req.headers.get("authorization") || "" }, body: JSON.stringify({ answer: { phone: chatId.replace("@c.us", ""), text: tx || String(fm?.caption || ""), file } }) }).then((r) => r.json()).catch(() => ({}));
        if (ar?.handled) return new Response(JSON.stringify({ ok: true, ask: true }), { headers: { "Content-Type": "application/json" } });
      }
    }
    if (u.typeWebhook === "outgoingMessageReceived" && chatId.endsWith("@c.us")) {
      const m = u.messageData;
      const tx = String(m?.textMessageData?.textMessage || m?.extendedTextMessageData?.text || "").trim();
      const tag = tx.startsWith("#") ? parseTag(tx) : null;
      if (tag) { // теги работают во всех чатах, и в тихом режиме тоже
        await applyTag(s, chatId, u.idMessage, tag);
        return new Response(JSON.stringify({ ok: true, tag: true }), { headers: { "Content-Type": "application/json" } });
      }
    }
  } catch (e) { console.error("wa-tag", e); }
  const r = await fetch(`${URL_}/functions/v1/potolki-bot?wa=1`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: req.headers.get("authorization") || "" }, body: raw });
  const txt = await r.text();
  // после ответа бота: разослать уведомления сметчикам о новых назначениях и вопросы, на которые бот не знает ответа
  try {
    const ask = fetch(`${URL_}/functions/v1/potolki-ask`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: req.headers.get("authorization") || "" }, body: JSON.stringify({ sweep: true }) }).catch(() => {});
    // @ts-ignore EdgeRuntime
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(ask);
  } catch (_) { /* не критично */ }
  try {
    const sweep = fetch(`${URL_}/functions/v1/potolki-notify`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: req.headers.get("authorization") || "" }, body: JSON.stringify({ sweep: true }) }).catch(() => {});
    // @ts-ignore EdgeRuntime
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(sweep);
  } catch (_) { /* не критично */ }
  return new Response(txt, { status: r.status, headers: { "Content-Type": "application/json" } });
});
