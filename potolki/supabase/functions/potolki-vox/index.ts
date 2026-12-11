// Разовая расшифровка голосовых сотрудников из чатов (Groq whisper). Ничего не сохраняет, только возвращает текст для разбора.
// Вызов: {code, days?:7, offset?:0, limit?:12, role?:"manager"}
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("access_code,stt_key,wa_id,wa_token").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  if (!s || !b.code || b.code !== s.access_code) return json({ ok: false }, 401);
  if (!s.stt_key) return json({ ok: false, error: "нет ключа" });
  if (b.op === "try") {
    const { data: m } = await sb.from("potolki_messages").select("text").eq("id", Number(b.id)).single();
    const url = /§media§audio§(\S+)/.exec(m?.text || "")?.[1];
    if (!url) return json({ ok: false, error: "нет файла" });
    const blob = await (await fetch(url)).blob();
    const res: unknown[] = [];
    for (const t of b.tests || []) {
      const fd = new FormData();
      fd.append("file", new File([blob], "a.ogg", { type: blob.type || "audio/ogg" }));
      fd.append("model", t.model || "whisper-large-v3-turbo");
      fd.append("response_format", "verbose_json");
      if (t.language) fd.append("language", t.language);
      if (t.temperature !== undefined) fd.append("temperature", String(t.temperature));
      if (t.prompt) fd.append("prompt", t.prompt);
      const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${s.stt_key}` }, body: fd });
      const j = await r.json().catch(() => ({}));
      res.push({ t, status: r.status, dur: j.duration, lang: j.language, text: String(j.text || j.error?.message || "").slice(0, 900) });
    }
    return json({ ok: true, size: blob.size, type: blob.type, res });
  }
  if (b.op === "restore") {
    const { data: st } = await sb.from("potolki_settings").select("wa_id,wa_token").eq("id", 1).single();
    const sinceR = new Date(Date.now() - (Number(b.days) || 7) * 864e5).toISOString();
    const { data: rows } = await sb.from("potolki_messages").select("id,lead_id,created_at,text").eq("role", b.role || "manager").like("text", "🎤%").not("text", "like", "%§media§%").gte("created_at", sinceR).order("id");
    const byLead = new Map<number, any[]>();
    for (const r of rows || []) byLead.set(r.lead_id, [...(byLead.get(r.lead_id) || []), r]);
    const t0 = Date.now(); let fixed = 0, leads = 0, left = 0;
    for (const [lid, arr] of byLead) {
      if (Date.now() - t0 > 100_000) { left++; continue; }
      const { data: l } = await sb.from("potolki_leads").select("wa_chat").eq("id", lid).single();
      if (!l?.wa_chat) continue;
      const r = await fetch(`https://api.green-api.com/waInstance${st!.wa_id}/getChatHistory/${st!.wa_token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, count: 200 }) });
      leads++;
      if (r.ok) {
        const h = (await r.json().catch(() => [])) as any[];
        const au = (Array.isArray(h) ? h : []).filter((x) => x.type === "outgoing" && x.typeMessage === "audioMessage" && x.downloadUrl);
        for (const m of arr) {
          const ts = new Date(m.created_at).getTime() / 1000;
          const hit = au.filter((x) => Math.abs(x.timestamp - ts) <= 8).sort((a, c) => Math.abs(a.timestamp - ts) - Math.abs(c.timestamp - ts))[0];
          if (hit) { await sb.from("potolki_messages").update({ text: "🎤 Голосовое сообщение\n§media§audio§" + hit.downloadUrl }).eq("id", m.id); fixed++; }
        }
      }
      await sleep(5500);
    }
    return json({ ok: true, fixed, leads, left });
  }
  const since = new Date(Date.now() - (Number(b.days) || 7) * 864e5).toISOString();
  const { data: ms } = await sb.from("potolki_messages").select("id,lead_id,text,created_at").eq("role", b.role || "manager").like("text", "%§media§audio§%").gte("created_at", since).order("id").range(Number(b.offset) || 0, (Number(b.offset) || 0) + (Number(b.limit) || 12) - 1);
  const out: unknown[] = [];
  for (const m of ms || []) {
    const url = /§media§audio§(\S+)/.exec(m.text)?.[1];
    if (!url) continue;
    try {
      const f = await fetch(url);
      if (!f.ok) { out.push({ id: m.id, lead: m.lead_id, error: "файл " + f.status }); continue; }
      const blob = await f.blob();
      const fd = new FormData();
      fd.append("file", new File([blob], "a.ogg", { type: blob.type || "audio/ogg" }));
      fd.append("model", "whisper-large-v3-turbo");
      fd.append("response_format", "json");
      const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${s.stt_key}` }, body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { out.push({ id: m.id, lead: m.lead_id, error: "groq " + r.status }); continue; }
      const { data: prev } = await sb.from("potolki_messages").select("role,text").eq("lead_id", m.lead_id).lt("id", m.id).neq("role", "system").order("id", { ascending: false }).limit(1);
      out.push({ id: m.id, lead: m.lead_id, q: prev?.[0]?.role === "client" ? String(prev[0].text).replace(/\n?§media§\S+/g, "").slice(0, 160) : null, a: String(j.text || "").slice(0, 700) });
    } catch (e) { out.push({ id: m.id, lead: m.lead_id, error: String(e).slice(0, 60) }); }
  }
  return json({ ok: true, n: out.length, out });
});
