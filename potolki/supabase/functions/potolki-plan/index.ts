// Планировщик клиентов: категория (горячий / напомнить / интересуется), дата следующего контакта, дата монтажа (mount_at).
// Отдельная функция, чтобы не трогать основного бота. Деплой: --no-verify-jwt
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code").eq("id", 1).single();
    const code = String(b.code || "");
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    // Клиент «по сарафану» (без WhatsApp-переписки): создаёт сотрудник вручную. Бот в таком чате молчит.
    if (b.op === "create") {
      const name = String(b.name || "").trim().slice(0, 80);
      if (!name) return json({ error: "Введите имя" }, 400);
      let d = String(b.phone || "").replace(/\D/g, "");
      if (d.length === 11 && d[0] === "8") d = "7" + d.slice(1);
      if (d.length === 10 && d[0] === "7") d = "7" + d;
      const wa = d.length === 11 && d[0] === "7" ? d + "@c.us" : null;
      if (wa) {
        const { data: ex } = await sb.from("potolki_leads").select("id,name,status").eq("wa_chat", wa).neq("status", "lost").order("created_at", { ascending: false }).limit(1);
        if (ex?.[0]) { if (!ex[0].name) await sb.from("potolki_leads").update({ name }).eq("id", ex[0].id); return json({ ok: true, id: ex[0].id, existed: true }); }
      }
      const row: Record<string, unknown> = { tg_chat_id: 0, name, phone: d ? "+" + d : null, wa_chat: wa, bot_on: false, temp: "hot", source: "сарафан", last_at: new Date().toISOString() };
      for (const k of ["district", "address", "note"]) { const v = String(b[k] || "").trim(); if (v) row[k] = v.slice(0, 300); }
      const { data: nl, error } = await sb.from("potolki_leads").insert(row).select("id").single();
      if (error) throw error;
      await sb.from("potolki_messages").insert({ lead_id: nl.id, role: "system", text: "Клиент по сарафанному радио, добавлен вручную. Бот в этом чате молчит" });
      return json({ ok: true, id: nl.id });
    }
    const id = Number(b.id);
    if (!id) return json({ error: "Нет заявки" }, 400);
    // Отметка звонка в WhatsApp в переписке (звонки Green API в чат не передаёт): мы позвонили / клиент звонил
    if (b.op === "call") {
      const t = b.dir === "in" ? "📞 Клиент звонил в WhatsApp" : "📞 Мы позвонили клиенту в WhatsApp";
      const { error } = await sb.from("potolki_messages").insert({ lead_id: id, role: "system", text: t });
      if (error) throw error;
      return json({ ok: true });
    }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if ("temp" in b) { if (b.temp !== null && !["hot", "remind", "info"].includes(b.temp)) return json({ error: "Неверная группа" }, 400); patch.temp = b.temp; }
    if ("next_at" in b) { if (b.next_at !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.next_at))) return json({ error: "Неверная дата" }, 400); patch.next_at = b.next_at || null; }
    // Монтаж: дата и время (ISO) или null — снять. Статус не меняем.
    if ("mount_at" in b) { if (b.mount_at !== null && isNaN(Date.parse(String(b.mount_at)))) return json({ error: "Неверная дата монтажа" }, 400); patch.mount_at = b.mount_at ? new Date(String(b.mount_at)).toISOString() : null; }
    if ("mount_dur" in b) { const n = b.mount_dur === null ? null : Math.round(Number(b.mount_dur)); if (n !== null && !(n >= 15 && n <= 30240)) return json({ error: "Длительность 15 мин – 3 недели" }, 400); patch.mount_dur = n; }
    if ("mount_team" in b) { const n = b.mount_team === null ? null : Number(b.mount_team); if (n !== null) { const { data: t } = await sb.from("potolki_teams").select("id").eq("id", n).maybeSingle(); if (!t) return json({ error: "Такой бригады нет" }, 400); } patch.mount_team = n; }
    if ("mount_at" in b || "mount_team" in b) { patch.crew_status = null; patch.crew_note = null; patch.crew_at = null; patch.mount_done_at = null; }
    const { error } = await sb.from("potolki_leads").update(patch).eq("id", id);
    if (error) throw error;
    if ("mount_at" in b) {
      const t = patch.mount_at ? new Date(String(patch.mount_at)).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
      await sb.from("potolki_messages").insert({ lead_id: id, role: "system", text: t ? `Монтаж назначен на ${t}${patch.mount_dur ? `, примерно ${Number(patch.mount_dur) >= 1440 ? Math.round(Number(patch.mount_dur) / 1440) + " дн." : (Math.floor(Number(patch.mount_dur) / 60) ? Math.floor(Number(patch.mount_dur) / 60) + " ч" : "") + (Number(patch.mount_dur) % 60 ? " " + (Number(patch.mount_dur) % 60) + " мин" : "")}` : ""}${patch.mount_team ? `, ${(await sb.from("potolki_teams").select("name").eq("id", patch.mount_team).maybeSingle()).data?.name || "бригада " + patch.mount_team}` : ""}` : "Монтаж снят" });
    }
    return json({ ok: true });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
