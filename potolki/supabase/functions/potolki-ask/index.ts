// Вопрос сметчикам: когда бот позвал менеджера (не знает ответа), вопрос уходит в WhatsApp сметчикам региона клиента.
// Кто первым ответил, его ответ уходит клиенту, остальным сообщается, что ответ получен; ответ становится знанием бота (potolki-learn).
// Вызовы (Bearer webhook_secret): {sweep:true} разослать новые вопросы; {answer:{phone,text}} ответ сметчика (из potolki-wa).
// Режим «бот молчит» / тест: если задан wa_only, сметчикам пишем только если их номер и чат клиента в списке; в тихом режиме рассылки нет.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
const norm = (v: unknown) => { const x = String(v || "").replace(/\D/g, ""); return x.length === 11 && x.startsWith("8") ? "7" + x.slice(1) : x.length === 10 ? "7" + x : x; };
const waOnly = (v: string | null) => String(v || "").split(/[,;\s]+/).map(norm).filter((x) => x.length >= 10);
const strip = (t: string) => String(t || "").replace(/\n?§media§\S+/g, "").replace(/\s+/g, " ").trim();
const WINDOW_H = 3;
async function wa(s: any, phone: string, message: string) {
  const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
  const r = await fetch(`${base}/sendMessage/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: norm(phone) + "@c.us", message }) });
  return r.ok;
}
async function waFile(s: any, phone: string, url: string, caption: string) {
  const base = `${s.wa_api || `https://${String(s.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s.wa_id}`;
  const fileName = url.split("/").pop()?.split("?")[0] || "file";
  const r = await fetch(`${base}/sendFileByUrl/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: norm(phone) + "@c.us", urlFile: url, fileName, caption }) });
  if (!r.ok) await wa(s, phone, caption + "\n" + url);
}
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("webhook_secret,wa_id,wa_token,wa_api,wa_only").eq("id", 1).single();
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!s || auth !== s.webhook_secret || !s.wa_id) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const only = waOnly(s.wa_only);
  const since = new Date(Date.now() - WINDOW_H * 3600e3).toISOString();
  const { data: ests } = await sb.from("potolki_estimators").select("id,name,phone,districts").eq("active", true);
  const withPhone = (ests || []).filter((e: any) => norm(e.phone).length >= 10);

  if (b.sweep) {
    const { data: calls } = await sb.from("potolki_messages").select("id,lead_id,text").eq("role", "system").like("text", "Бот позвал менеджера%").gte("created_at", since).order("id");
    // голосовое, которое бот не смог расшифровать (он просит написать текстом), тоже считается вопросом к сметчику
    const { data: vf } = await sb.from("potolki_messages").select("id,lead_id").eq("role", "bot").or("text.like.Пока не могу прослушать%,text.like.Не расслышал голосовое%").gte("created_at", since).order("id");
    const all = [...(calls || []), ...(vf || []).map((v: any) => ({ id: v.id, lead_id: v.lead_id, text: "Бот позвал менеджера: клиент прислал голосовое, бот не смог его расшифровать" }))];
    const out: unknown[] = [];
    for (const c of all) {
      const { data: done } = await sb.from("potolki_messages").select("id").eq("lead_id", c.lead_id).eq("role", "system").like("text", `ask-sent:${c.id}:%`).limit(1);
      if (done?.length) continue;
      const { data: l } = await sb.from("potolki_leads").select("*").eq("id", c.lead_id).single();
      if (!l || !l.wa_chat) continue;
      const chatNum = norm(String(l.wa_chat).replace("@c.us", ""));
      if (only.length && !only.includes(chatNum)) continue; // тест/тихий режим: клиентам и сметчикам не пишем
      const d = String(l.district || "").toLowerCase();
      let pick = withPhone.filter((e: any) => d && (e.districts || []).some((x: string) => d.includes(String(x).toLowerCase().slice(0, 5))));
      if (!pick.length) pick = withPhone;
      if (only.length) pick = pick.filter((e: any) => only.includes(norm(e.phone)));
      if (!pick.length) continue;
      const { data: ms } = await sb.from("potolki_messages").select("role,text").eq("lead_id", l.id).eq("role", "client").order("id", { ascending: false }).limit(4);
      const mediaUrl = /§media§(?:audio|video|image|file)§(\S+)/.exec((ms || []).map((m: any) => m.text).find((x: string) => /§media§/.test(x)) || "")?.[1];
      const q = (ms || []).reverse().map((m: any) => strip(m.text)).filter(Boolean).join(" / ").slice(0, 400);
      const reason = strip(c.text.replace(/^Бот позвал менеджера:\s*/, "")).slice(0, 200);
      const msg = `❓ Вопрос от клиента${l.district ? " (" + l.district + ")" : ""}\nКлиент: ${q || "—"}\n${reason ? "Бот не знает: " + reason + "\n" : ""}\nОтветьте одним сообщением. Первый ответ передам клиенту, остальным сообщу, что ответ уже получен.`;
      let sent = 0;
      for (const e of pick) if (await wa(s, e.phone, msg)) { sent++; if (mediaUrl) await waFile(s, e.phone, mediaUrl, "Файл клиента к вопросу выше"); }
      if (sent) await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `ask-sent:${c.id}:${pick.map((e: any) => e.id).join(",")}` });
      out.push({ lead: l.id, to: pick.map((e: any) => e.name), sent });
    }
    return json({ ok: true, results: out });
  }

  if (b.answer) {
    const ph = norm(b.answer.phone), text = String(b.answer.text || "").trim();
    const file = b.answer.file?.url ? b.answer.file : null;
    const est = withPhone.find((e: any) => norm(e.phone) === ph);
    if (!est || (!text && !file)) return json({ ok: true, handled: false });
    const { data: asks } = await sb.from("potolki_messages").select("id,lead_id,text").eq("role", "system").like("text", "ask-sent:%").gte("created_at", since).order("id", { ascending: false });
    for (const a of asks || []) {
      const [, callId, ids] = String(a.text).split(":");
      if (!(ids || "").split(",").includes(String(est.id))) continue;
      const { data: closed } = await sb.from("potolki_messages").select("id").eq("lead_id", a.lead_id).eq("role", "system").like("text", `ask-closed:${callId}:%`).limit(1);
      if (closed?.length) continue;
      const { data: l } = await sb.from("potolki_leads").select("*").eq("id", a.lead_id).single();
      await sb.from("potolki_messages").insert({ lead_id: a.lead_id, role: "system", text: `ask-closed:${callId}:${est.name}` });
      const kindOf: Record<string, [string, string]> = { audioMessage: ["audio", "🎤 Голосовое сообщение"], videoMessage: ["video", "🎥 Видео"], imageMessage: ["image", "📷 Фото"], documentMessage: ["file", "📎 Файл"] };
      const [kind, label] = file ? (kindOf[file.kind] || ["file", "📎 Файл"]) : ["", ""];
      let heard = "";
      if (file && kind === "audio") {
        try { // расшифровка голосового для CRM (если есть ключ Groq)
          const { data: st } = await sb.from("potolki_settings").select("stt_key").eq("id", 1).single();
          if (st?.stt_key) {
            const f = await fetch(file.url); const blob = await f.blob();
            const fd = new FormData(); fd.append("file", new File([blob], "a.ogg", { type: blob.type || "audio/ogg" })); fd.append("model", "whisper-large-v3-turbo"); fd.append("response_format", "json");
            const gr = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${st.stt_key}` }, body: fd });
            if (gr.ok) heard = String((await gr.json()).text || "").trim().slice(0, 500);
          }
        } catch (_) { /* без расшифровки */ }
      }
      if (l?.wa_chat) { const chat = String(l.wa_chat).replace("@c.us", ""); if (file) await waFile(s, chat, file.url, text); else await wa(s, chat, text); }
      await sb.from("potolki_messages").insert({ lead_id: a.lead_id, role: "manager", text: file ? `${label}${text ? " " + text : ""}\n§media§${kind}§${file.url}` : text });
      await sb.from("potolki_messages").insert({ lead_id: a.lead_id, role: "system", text: `Ответ на вопрос дал сметчик ${est.name}, передан клиенту${heard ? ". Голосовое: «" + heard + "»" : ""}` });
      await sb.from("potolki_leads").update({ last_at: new Date().toISOString() }).eq("id", a.lead_id);
      await wa(s, est.phone, "Спасибо, ответ передан клиенту ✅");
      for (const o of ids.split(",")) { const e2 = withPhone.find((e: any) => String(e.id) === o); if (e2 && e2.id !== est.id) await wa(s, e2.phone, `Ответ на вопрос клиента уже дал ${est.name}. Спасибо!`); }
      return json({ ok: true, handled: true, lead: a.lead_id });
    }
    return json({ ok: true, handled: false });
  }
  return json({ ok: false, error: "unknown" }, 400);
});
