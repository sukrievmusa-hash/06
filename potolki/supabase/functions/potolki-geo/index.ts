// Геопозиция (потолки). {code, op:"send", id, lat, lng} — отправить геопозицию клиенту из CRM (WhatsApp sendLocation / Telegram sendLocation).
// {code(владелец), op:"fix"} — починить старые сообщения «Геопозиция … undefined,undefined» из импорта: координаты берутся из истории Green API.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("*").eq("id", 1).single();
    const code = String(b.code || "");
    const base = `${s?.wa_api || `https://${String(s?.wa_id).slice(0, 4)}.api.greenapi.com`}/waInstance${s?.wa_id}`;
    if (b.op === "keep") {
      // копирует временные ссылки Green API (yandexcloud) в наше хранилище, пока они ещё живы
      if (!code || code !== s?.access_code) return json({ error: "Только владелец" }, 401);
      const { data: rows } = await sb.from("potolki_messages").select("id,text").like("text", "%§media§%yandexcloud%").order("id").range(Number(b.from) || 0, (Number(b.from) || 0) + 24);
      let kept = 0, dead = 0, big = 0;
      for (const m of rows || []) {
        const u = /§media§(\w+)§(\S+)/.exec(m.text);
        if (!u) continue;
        try {
          const r = await fetch(u[2]);
          if (!r.ok) { dead++; continue; }
          const buf = new Uint8Array(await r.arrayBuffer());
          if (buf.length > 20 * 1024 * 1024) { big++; continue; }
          const ext = (u[2].match(/\.(\w{2,5})(?:\?|$)/)?.[1] || "bin").toLowerCase();
          const path = `in/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
          const up = await sb.storage.from("potolki-out").upload(path, buf, { contentType: r.headers.get("content-type") || "application/octet-stream", upsert: false });
          if (up.error) { dead++; continue; }
          await sb.from("potolki_messages").update({ text: m.text.replace(u[2], `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/potolki-out/${path}`) }).eq("id", m.id);
          kept++;
        } catch (_) { dead++; }
      }
      return json({ ok: true, kept, dead, big, next: (rows?.length || 0) === 25 ? (Number(b.from) || 0) + 25 : null });
    }
    if (b.op === "fix") {
      if (!code || code !== s?.access_code) return json({ error: "Только владелец" }, 401);
      const { data: bad } = await sb.from("potolki_messages").select("id,lead_id,created_at").like("text", "📍 Геопозиция%undefined%");
      const byLead = new Map<number, any[]>();
      for (const m of bad || []) byLead.set(m.lead_id, [...(byLead.get(m.lead_id) || []), m]);
      let fixed = 0, failed = 0;
      for (const [lead, rows] of byLead) {
        const { data: l } = await sb.from("potolki_leads").select("wa_chat").eq("id", lead).single();
        if (!l?.wa_chat) { failed += rows.length; continue; }
        await sleep(5500);
        const r = await fetch(`${base}/getChatHistory/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, count: 300 }) });
        if (!r.ok) { failed += rows.length; continue; }
        const hist = await r.json().catch(() => []);
        const locs = (Array.isArray(hist) ? hist : []).filter((m: any) => m.typeMessage === "locationMessage" && m.location && m.location.latitude != null);
        for (const row of rows) {
          const t = Math.floor(new Date(row.created_at).getTime() / 1000);
          const hit = locs.find((m: any) => Math.abs(m.timestamp - t) <= 2);
          if (!hit) { failed++; continue; }
          await sb.from("potolki_messages").update({ text: `📍 Геопозиция https://maps.google.com/?q=${hit.location.latitude},${hit.location.longitude}` }).eq("id", row.id);
          fixed++;
        }
      }
      return json({ ok: true, fixed, failed });
    }
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error("Нет координат");
    const { data: l } = await sb.from("potolki_leads").select("*").eq("id", Number(b.id)).single();
    if (!l) throw new Error("Заявка не найдена");
    if (l.wa_chat) {
      if (!s.wa_id || !s.wa_token) throw new Error("WhatsApp не подключён");
      const r = await fetch(`${base}/sendLocation/${s.wa_token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: l.wa_chat, latitude: lat, longitude: lng, nameLocation: String(b.name || "").slice(0, 80), address: String(b.address || "").slice(0, 120) }) });
      if (!r.ok) throw new Error("Green API " + r.status);
    } else if (l.tg_chat_id > 0 && s.tg_token) {
      const r = await (await fetch(`https://api.telegram.org/bot${s.tg_token}/sendLocation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: l.tg_chat_id, latitude: lat, longitude: lng }) })).json();
      if (!r.ok) throw new Error(r.description || "Telegram не принял геопозицию");
    } else throw new Error("У этой заявки нет чата в мессенджере");
    await sb.from("potolki_messages").insert({ lead_id: l.id, role: "manager", text: `📍 Геопозиция https://maps.google.com/?q=${lat},${lng}` });
    const upd: Record<string, unknown> = { last_at: new Date().toISOString() };
    if (l.bot_on) upd.bot_on = false;
    await sb.from("potolki_leads").update(upd).eq("id", l.id);
    if (l.bot_on) await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: "Сотрудник отправил геопозицию из CRM, бот в этом чате молчит" });
    return json({ ok: true });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
