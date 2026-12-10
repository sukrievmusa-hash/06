// Отправка фото, видео, файлов и голосовых клиенту из чата CRM (потолки). Файл кладём в публичное хранилище и шлём ссылкой.
// Маленький файл приходит сюда base64; большой (видео) браузер сам заливает по подписанной ссылке (op:"sign"), а сюда шлёт только path.
import { createClient } from "npm:@supabase/supabase-js@2";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const OK_MIME = /^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm|3gpp|x-m4v|mpeg)|audio\/(ogg|webm|mp4|mpeg|aac|x-m4a|wav|m4a|amr|3gpp)|application\/(pdf|msword|zip|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|vnd\.ms-excel)|text\/plain)/;
const MAX = 45 * 1024 * 1024;
const MARK = "§media§";
async function addMsg(lead: number, role: string, text: string) {
  await sb.from("potolki_messages").insert({ lead_id: lead, role, text });
  await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", lead);
}
const extOf = (name: string, mime: string) => (name.match(/\.(\w{1,5})$/)?.[1]) || ({ "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a" } as Record<string, string>)[mime] || (mime.split("/")[1] || "bin").replace(/[^a-z0-9]/g, "").slice(0, 5);
const kindOf = (k: string, mime: string) => k === "voice" ? "voice" : mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
    const code = String(b.code || "");
    const owner = !!code && code === s?.access_code;
    if (!code || (!owner && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);

    // разовая настройка хранилища: видео до 50 МБ
    if (b.op === "setup") {
      if (!owner) return json({ error: "Только владелец" }, 403);
      const r = await sb.storage.updateBucket("potolki-out", { public: true, fileSizeLimit: 50 * 1024 * 1024 });
      // проверка загрузки по подписанной ссылке так же, как это делает браузер
      const p = `out/selftest-${Date.now()}.mp4`;
      const sg = await sb.storage.from("potolki-out").createSignedUploadUrl(p);
      let put = 0, txt = "";
      if (sg.data) {
        const big = new Uint8Array(12 * 1024 * 1024);
        const pr = await fetch(`${URL_}/storage/v1/object/upload/sign/potolki-out/${p}?token=${sg.data.token}`, { method: "PUT", headers: { "content-type": "video/mp4", "x-upsert": "false", apikey: ANON, authorization: "Bearer " + ANON }, body: big });
        put = pr.status; txt = (await pr.text()).slice(0, 200);
        await sb.storage.from("potolki-out").remove([p]);
      }
      return json({ ok: !r.error, error: r.error?.message, sign: sg.error?.message || "ok", put, txt });
    }
    // подписанная ссылка, чтобы браузер залил большой файл напрямую
    if (b.op === "sign") {
      const mime = String(b.mime || "").toLowerCase();
      if (!OK_MIME.test(mime)) throw new Error("Такой тип файла не поддерживается (" + (mime || "неизвестный") + ")");
      if (Number(b.size) > MAX) throw new Error("Файл больше 45 МБ");
      const path = `out/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extOf(String(b.name || ""), mime)}`;
      const r = await sb.storage.from("potolki-out").createSignedUploadUrl(path);
      if (r.error) throw new Error("Не удалось подготовить загрузку: " + r.error.message);
      return json({ ok: true, path, upload: `${URL_}/storage/v1/object/upload/sign/potolki-out/${path}?token=${r.data.token}`, apikey: ANON });
    }

    const { data: l } = await sb.from("potolki_leads").select("*").eq("id", Number(b.id)).single();
    if (!l) throw new Error("Заявка не найдена");
    let mime = "", path = "";
    const clean = String(b.name || "file").replace(/[^\w.\-а-яёА-ЯЁ ]/g, "_").slice(-80) || "file";
    if (b.path) {
      path = String(b.path);
      if (!/^out\/[\w.-]+$/.test(path)) throw new Error("Неверный путь файла");
      mime = String(b.mime || "").toLowerCase();
      if (!OK_MIME.test(mime)) throw new Error("Такой тип файла не поддерживается (" + mime + ")");
      const dir = await sb.storage.from("potolki-out").list("out", { search: path.slice(4), limit: 1 });
      if (!dir.data?.length) throw new Error("Файл не загрузился, попробуйте ещё раз");
    } else {
      const m = String(b.data || "").match(/^data:([\w.+\/-]+)(?:;[\w=.+-]+)*;base64,(.+)$/);
      if (!m) throw new Error("Нет файла");
      mime = m[1].toLowerCase();
      if (!OK_MIME.test(mime)) throw new Error("Такой тип файла не поддерживается (" + mime + ")");
      const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
      if (bin.length > 12 * 1024 * 1024) throw new Error("Файл слишком большой для этого способа");
      path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extOf(clean, mime)}`;
      const up = await sb.storage.from("potolki-out").upload(path, bin, { contentType: mime, upsert: false });
      if (up.error) throw new Error("Не удалось сохранить файл: " + up.error.message);
    }
    const kind = kindOf(String(b.kind || ""), mime);
    const ext = path.split(".").pop() || "bin";
    const url = `${URL_}/storage/v1/object/public/potolki-out/${path}`;
    const caption = String(b.caption || "").slice(0, 500);
    const fname = kind === "voice" ? `voice.${ext}` : kind === "video" ? `video.${ext}` : (/\.\w{1,5}$/.test(clean) ? clean : `${clean}.${ext}`);
    if (l.wa_chat) {
      if (!s.wa_id || !s.wa_token) throw new Error("WhatsApp не подключён");
      const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
      const r = await fetch(`${base}/sendFileByUrl/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, urlFile: url, fileName: fname, caption }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Green API ${r.status}: ${JSON.stringify(j).slice(0, 120)}`);
    } else if (l.tg_chat_id > 0 && s.tg_token) {
      const [method, field] = kind === "image" ? ["sendPhoto", "photo"] : kind === "video" ? ["sendVideo", "video"] : kind === "voice" || kind === "audio" ? ["sendAudio", "audio"] : ["sendDocument", "document"];
      const r = await (await fetch(`https://api.telegram.org/bot${s.tg_token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: l.tg_chat_id, [field]: url, caption }) })).json();
      if (!r.ok) throw new Error(r.description || "Telegram не принял файл");
    } else throw new Error("У этой заявки нет чата в мессенджере");
    const label = kind === "image" ? "📷 Фото" : kind === "video" ? "🎥 Видео" : kind === "voice" || kind === "audio" ? "🎤 Голосовое сообщение" : "📎 " + fname;
    const mk = kind === "voice" ? "audio" : kind;
    await addMsg(l.id, "manager", label + (caption ? ": " + caption : "") + `\n${MARK}${mk}§${url}`);
    if (l.bot_on) { await sb.from("potolki_leads").update({ bot_on: false }).eq("id", l.id); await addMsg(l.id, "system", "Сотрудник отправил файл из CRM, бот в этом чате молчит"); }
    return json({ ok: true, url });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
