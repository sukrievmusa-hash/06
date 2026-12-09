// Отправка фото, файлов и голосовых клиенту из чата CRM (потолки). Файл кладём в публичное хранилище и шлём ссылкой.
import { createClient } from "npm:@supabase/supabase-js@2";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const OK_MIME = /^(image\/(jpeg|png|webp)|audio\/(ogg|webm|mp4|mpeg|aac|x-m4a|wav|m4a)|application\/(pdf|msword|zip|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|vnd\.ms-excel)|text\/plain)/;
async function addMsg(lead: number, role: string, text: string) {
  await sb.from("potolki_messages").insert({ lead_id: lead, role, text });
  await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", lead);
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
    const code = String(b.code || "");
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    const { data: l } = await sb.from("potolki_leads").select("*").eq("id", Number(b.id)).single();
    if (!l) throw new Error("Заявка не найдена");
    const kind = ["image", "file", "voice"].includes(b.kind) ? b.kind : "file";
    const m = String(b.data || "").match(/^data:([\w.+\/-]+)(?:;[\w=.+-]+)*;base64,(.+)$/);
    if (!m) throw new Error("Нет файла");
    const mime = m[1].toLowerCase();
    if (!OK_MIME.test(mime)) throw new Error("Такой тип файла не поддерживается (" + mime + ")");
    const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    if (bin.length > 8 * 1024 * 1024) throw new Error("Файл больше 8 МБ");
    const clean = String(b.name || "file").replace(/[^\w.\-а-яёА-ЯЁ ]/g, "_").slice(-80) || "file";
    const ext = (clean.match(/\.(\w{1,5})$/)?.[1]) || (mime.split("/")[1] || "bin").replace(/[^a-z0-9]/g, "").slice(0, 5);
    const path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const up = await sb.storage.from("potolki-out").upload(path, bin, { contentType: mime, upsert: false });
    if (up.error) throw new Error("Не удалось сохранить файл: " + up.error.message);
    const url = `${URL_}/storage/v1/object/public/potolki-out/${path}`;
    const caption = String(b.caption || "").slice(0, 500);
    const fname = kind === "voice" ? `voice.${ext}` : (/\.\w{1,5}$/.test(clean) ? clean : `${clean}.${ext}`);
    if (l.wa_chat) {
      if (!s.wa_id || !s.wa_token) throw new Error("WhatsApp не подключён");
      const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
      const r = await fetch(`${base}/sendFileByUrl/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, urlFile: url, fileName: fname, caption }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Green API ${r.status}: ${JSON.stringify(j).slice(0, 120)}`);
    } else if (l.tg_chat_id > 0 && s.tg_token) {
      const method = kind === "image" ? "sendPhoto" : mime.startsWith("audio/") ? "sendAudio" : "sendDocument";
      const field = kind === "image" ? "photo" : mime.startsWith("audio/") ? "audio" : "document";
      const r = await (await fetch(`https://api.telegram.org/bot${s.tg_token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: l.tg_chat_id, [field]: url, caption }) })).json();
      if (!r.ok) throw new Error(r.description || "Telegram не принял файл");
    } else throw new Error("У этой заявки нет чата в мессенджере");
    await addMsg(l.id, "manager", (kind === "image" ? "📷 Фото" : kind === "voice" ? "🎤 Голосовое сообщение" : "📎 " + fname) + (caption ? ": " + caption : ""));
    if (l.bot_on) { await sb.from("potolki_leads").update({ bot_on: false }).eq("id", l.id); await addMsg(l.id, "system", "Сотрудник отправил файл из CRM, бот в этом чате молчит"); }
    return json({ ok: true, url });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
