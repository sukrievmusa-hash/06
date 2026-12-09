// Аватарки клиентов (потолки): берёт фото профиля WhatsApp (Green API getAvatar) / Telegram, кладёт в публичный бакет potolki-out/av,
// отдаёт карту {ключ: url}. Ключ: цифры номера WhatsApp или tg<chat_id>. Auth: code CRM.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const WEEK = 7 * 864e5;
async function save(key: string, bytes: Uint8Array | null, ct = "image/jpeg") {
  const b = sb.storage.from("potolki-out");
  if (bytes) { await b.remove([`av/${key}.none`]); await b.upload(`av/${key}.jpg`, bytes, { contentType: ct, upsert: true }); }
  else await b.upload(`av/${key}.none`, new Uint8Array([48]), { contentType: "text/plain", upsert: true });
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || !(auth === s.webhook_secret || (b.code && (b.code === s.access_code || (s.staff_code && b.code === s.staff_code))))) return json({ ok: false }, 401);
  const bucket = sb.storage.from("potolki-out");
  const { data: files } = await bucket.list("av", { limit: 1000 });
  const have = new Map<string, { jpg: boolean; at: number }>();
  for (const f of files || []) {
    const m = String(f.name).match(/^(.+)\.(jpg|none)$/); if (!m) continue;
    const at = new Date(f.updated_at || f.created_at || 0).getTime();
    const cur = have.get(m[1]);
    if (!cur || at > cur.at) have.set(m[1], { jpg: m[2] === "jpg", at });
  }
  const { data: leads } = await sb.from("potolki_leads").select("id,wa_chat,tg_chat_id").order("last_at", { ascending: false }).limit(120);
  const todo: { key: string; wa?: string; tg?: number }[] = [];
  for (const l of leads || []) {
    const key = l.wa_chat ? String(l.wa_chat).replace("@c.us", "") : l.tg_chat_id > 0 ? "tg" + l.tg_chat_id : "";
    if (!key) continue;
    const h = have.get(key);
    if (!h || Date.now() - h.at > (h.jpg ? WEEK : 2 * 864e5)) todo.push(l.wa_chat ? { key, wa: l.wa_chat } : { key, tg: l.tg_chat_id });
  }
  const dbg: unknown[] = [];
  for (const t of todo.slice(0, 6)) {
    try {
      let url = "";
      if (t.wa && s.wa_id && s.wa_token) {
        const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
        const r = await fetch(`${base}/getAvatar/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: t.wa }) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.available && j.urlAvatar) url = j.urlAvatar; else dbg.push({ key: t.key, status: r.status, available: j.available });
      } else if (t.tg && s.tg_token) {
        const p = await (await fetch(`https://api.telegram.org/bot${s.tg_token}/getUserProfilePhotos`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user_id: t.tg, limit: 1 }) })).json();
        const sizes = p?.result?.photos?.[0];
        if (sizes?.length) {
          const f = await (await fetch(`https://api.telegram.org/bot${s.tg_token}/getFile`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file_id: sizes[Math.min(1, sizes.length - 1)].file_id }) })).json();
          if (f?.result?.file_path) url = `https://api.telegram.org/file/bot${s.tg_token}/${f.result.file_path}`;
        }
      }
      if (url) {
        const img = await fetch(url);
        if (img.ok) { await save(t.key, new Uint8Array(await img.arrayBuffer()), img.headers.get("content-type") || "image/jpeg"); have.set(t.key, { jpg: true, at: Date.now() }); continue; }
      }
      await save(t.key, null); have.set(t.key, { jpg: false, at: Date.now() });
    } catch (e) { dbg.push({ key: t.key, err: String(e).slice(0, 80) }); }
  }
  const avatars: Record<string, string> = {};
  for (const [k, v] of have) if (v.jpg) avatars[k] = bucket.getPublicUrl(`av/${k}.jpg`).data.publicUrl + "?v=" + Math.floor(v.at / 1000);
  return json({ ok: true, avatars, pending: Math.max(0, todo.length - 6), dbg });
});
