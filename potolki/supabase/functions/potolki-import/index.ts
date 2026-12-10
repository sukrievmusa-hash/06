// Импорт старых WhatsApp-чатов (последние N дней) в CRM. Бот в них молчит (bot_on=false), чаты только читаются.
// Вызов: {days?:30, max?:18} с webhook_secret (Bearer) или code. Сам перезапускается, пока есть неимпортированные чаты.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MARK = "§media§";
function conv(m: any): string | null {
  const t = m.typeMessage;
  const cap = String(m.caption || "").trim();
  const mk = (label: string, kind: string) => (m.downloadUrl ? `${label}${cap ? " " + cap : ""}\n${MARK}${kind}§${m.downloadUrl}` : `${label}${cap ? " " + cap : ""}`);
  if (t === "textMessage") return m.textMessage || null;
  if (t === "extendedTextMessage" || t === "quotedMessage") return m.extendedTextMessage?.text || m.textMessage || null;
  if (t === "imageMessage") return mk("📷 Фото", "image");
  if (t === "videoMessage") return mk("🎥 Видео", "video");
  if (t === "audioMessage") return mk("🎤 Голосовое сообщение", "audio");
  if (t === "documentMessage") return mk("📎 " + (m.fileName || "Файл"), "file");
  if (t === "stickerMessage") return mk("Стикер", "image");
  if (t === "contactMessage") return "👤 Контакт: " + (m.nameContact || "");
  if (t === "locationMessage") return `📍 Геопозиция https://maps.google.com/?q=${(m.location||m).latitude},${(m.location||m).longitude}`;
  return null;
}
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("access_code,webhook_secret,wa_id,wa_token").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || !(auth === s.webhook_secret || (b.code && b.code === s.access_code))) return json({ ok: false }, 401);
  if (!s.wa_id || !s.wa_token) return json({ ok: false, error: "WhatsApp не подключён" });
  const base = `https://api.green-api.com/waInstance${s.wa_id}`;
  const days = Math.min(Number(b.days) || 30, 90), max = Math.min(Number(b.max) || 18, 30);
  const inc = await fetch(`${base}/lastIncomingMessages/${s.wa_token}?minutes=${days * 1440}`).then((r) => r.json()).catch(() => []);
  if (!Array.isArray(inc)) return json({ ok: false, error: "Green API: список чатов недоступен" });
  const chats = new Map<string, string>();
  for (const m of inc) if (typeof m.chatId === "string" && m.chatId.endsWith("@c.us")) if (!chats.has(m.chatId)) chats.set(m.chatId, m.senderName || "");
  const { data: ex } = await sb.from("potolki_leads").select("wa_chat").not("wa_chat", "is", null);
  const have = new Set<string>([...(ex || []).map((x: any) => x.wa_chat), ...(Array.isArray(b.skip) ? b.skip : [])]);
  const skip: string[] = Array.isArray(b.skip) ? [...b.skip] : [];
  const todo = [...chats.keys()].filter((c) => !have.has(c));
  const batch = todo.slice(0, max);
  let done = 0, failed = 0;
  const started = Date.now();
  for (const chat of batch) {
    if (Date.now() - started > 120_000) break;
    const r = await fetch(`${base}/getChatHistory/${s.wa_token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId: chat, count: 100 }) });
    if (!r.ok) { failed++; skip.push(chat); await sleep(r.status === 429 ? 8000 : 2000); continue; }
    const hist = await r.json().catch(() => []);
    const rows = (Array.isArray(hist) ? hist : []).filter((m: any) => m.timestamp).sort((a: any, b: any) => a.timestamp - b.timestamp)
      .map((m: any) => ({ role: m.type === "incoming" ? "client" : "manager", text: conv(m), at: new Date(m.timestamp * 1000).toISOString() }))
      .filter((x: any) => x.text);
    if (!rows.length) { skip.push(chat); have.add(chat); await sleep(5500); continue; }
    const first = rows[0].at, last = rows[rows.length - 1].at;
    const { data: lead, error } = await sb.from("potolki_leads").insert({ tg_chat_id: 0, wa_chat: chat, phone: "+" + chat.replace("@c.us", ""), name: chats.get(chat) || null, status: "new", bot_on: false, created_at: first, last_at: last, updated_at: last }).select("id").single();
    if (error || !lead) { failed++; skip.push(chat); await sleep(5500); continue; }
    await sb.from("potolki_messages").insert([{ lead_id: lead.id, role: "system", text: "Старый чат импортирован из WhatsApp. Бот в нём молчит.", created_at: first }, ...rows.map((x: any) => ({ lead_id: lead.id, role: x.role, text: x.text, created_at: x.at }))]);
    done++;
    await sleep(5500);
  }
  const remaining = Math.max(0, todo.length - done - (skip.length - (Array.isArray(b.skip) ? b.skip.length : 0)));
  if (remaining > 0) {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 2500);
    try { await fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/potolki-import", { method: "POST", signal: ac.signal, headers: { "content-type": "application/json", authorization: "Bearer " + s.webhook_secret }, body: JSON.stringify({ days, max, skip }) }); } catch (_) { /* отправлено */ }
  }
  return json({ ok: true, done, failed, remaining, total: chats.size });
});
