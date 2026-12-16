// CRM бригад монтажа: у каждой бригады свой код (таблица potolki_teams). Бригада видит только свои монтажи.
// Владелец (access_code) видит и меняет названия/коды бригад. Деплой: --no-verify-jwt. Бота не трогает.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const fails = new Map<string, { n: number; t: number }>();
const newCode = () => String(10000000 + Math.floor(Math.random() * 90000000));
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "?";
    const f = fails.get(ip);
    if (f && f.n >= 10 && Date.now() - f.t < 15 * 60e3) return json({ error: "Слишком много попыток, подождите 15 минут" }, 429);
    const b = await req.json();
    const code = String(b.code || "").trim();
    const bad = () => { const x = fails.get(ip); fails.set(ip, { n: (x && Date.now() - x.t < 15 * 60e3 ? x.n : 0) + 1, t: Date.now() }); return json({ error: "Неверный код" }, 401); };
    if (!code) return bad();
    // --- владелец: список бригад, переименовать, новый код ---
    if (b.op === "teams" || b.op === "team_save" || b.op === "team_add" || b.op === "team_del") {
      const { data: s } = await sb.from("potolki_settings").select("access_code").eq("id", 1).single();
      if (code !== s?.access_code) return bad();
      if (b.op === "team_add") {
        const n = String(b.name || "").trim().slice(0, 60);
        const { data: all } = await sb.from("potolki_teams").select("id");
        const { error } = await sb.from("potolki_teams").insert({ name: n || `Бригада ${(all?.length || 0) + 1}`, code: newCode() }); if (error) throw error;
      }
      if (b.op === "team_del") {
        const id = Number(b.id);
        const { count } = await sb.from("potolki_leads").select("id", { count: "exact", head: true }).eq("mount_team", id).is("mount_done_at", null).not("mount_at", "is", null);
        if (count) return json({ error: `У этой бригады ещё ${count} монтаж(ей). Сначала переназначьте или отметьте сделанными.` }, 400);
        await sb.from("potolki_leads").update({ mount_team: null }).eq("mount_team", id);
        const { error } = await sb.from("potolki_teams").delete().eq("id", id); if (error) throw error;
      }
      if (b.op === "team_save") {
        const id = Number(b.id); if (!(id >= 1)) return json({ error: "Нет бригады" }, 400);
        const p: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 60); if (!n) return json({ error: "Введите название" }, 400); p.name = n; }
        if (b.regen) p.code = newCode();
        if (b.phone !== undefined) { let d = String(b.phone || "").replace(/\D/g, ""); if (d.length === 11 && d[0] === "8") d = "7" + d.slice(1); if (d.length === 10) d = "7" + d; if (d && !(d.length === 11 && d[0] === "7")) return json({ error: "Номер в формате +7 7XX XXX XX XX" }, 400); p.phone = d || null; }
        const { error } = await sb.from("potolki_teams").update(p).eq("id", id); if (error) throw error;
      }
      const { data: teams } = await sb.from("potolki_teams").select("id,name,code,phone").order("id");
      return json({ teams });
    }
    // --- бригада ---
    const { data: team } = await sb.from("potolki_teams").select("id,name").eq("code", code).maybeSingle();
    if (!team) return bad();
    fails.delete(ip);
    if (b.op === "done") {
      const id = Number(b.id);
      const { data: l } = await sb.from("potolki_leads").select("id,mount_team").eq("id", id).maybeSingle();
      if (!l || l.mount_team !== team.id) return json({ error: "Это не ваш монтаж" }, 403);
      const at = b.undo ? null : new Date().toISOString();
      await sb.from("potolki_leads").update({ mount_done_at: at, ...(at ? { crew_status: null, crew_note: null, crew_at: null } : {}), updated_at: new Date().toISOString() }).eq("id", id);
      await sb.from("potolki_messages").insert({ lead_id: id, role: "system", text: `🔧 ${team.name}: ${at ? "монтаж сделан ✅" : "отметку «монтаж сделан» сняли"}` });
      return json({ ok: true });
    }
    if (b.op === "status") {
      const id = Number(b.id), st = String(b.status || "");
      if (!["enroute", "arrived", "delayed", "problem", "clear"].includes(st)) return json({ error: "Неверный статус" }, 400);
      const { data: l } = await sb.from("potolki_leads").select("id,mount_team,mount_done_at").eq("id", id).maybeSingle();
      if (!l || l.mount_team !== team.id) return json({ error: "Это не ваш монтаж" }, 403);
      const DELAYS = ["на 30 минут", "на 1 час", "на 2 часа", "на 1 день", "на 2 дня"];
      let note = String(b.note || "").trim().slice(0, 200), text = "";
      if (st === "delayed") { if (!DELAYS.includes(note)) return json({ error: "Выберите, на сколько" }, 400); text = `задерживается ${note}`; }
      else if (st === "problem") { if (!note) return json({ error: "Выберите причину" }, 400); text = `проблема: ${note}`; }
      else if (st === "enroute") text = "выехали к клиенту";
      else if (st === "arrived") text = "на месте";
      else text = "статус сброшен";
      const clear = st === "clear";
      await sb.from("potolki_leads").update({ crew_status: clear ? null : st, crew_note: clear ? null : (note || null), crew_at: clear ? null : new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id);
      await sb.from("potolki_messages").insert({ lead_id: id, role: "system", text: `🔧 ${team.name}: ${text}` });
      return json({ ok: true });
    }
    const from = new Date(Date.now() - 14 * 864e5).toISOString();
    const { data: jobs } = await sb.from("potolki_leads")
      .select("id,name,phone,district,address,mount_at,mount_dur,mount_done_at,status,crew_status,crew_note,crew_at,area_m2,area_text,stage,note,amount,estimator_id")
      .eq("mount_team", team.id).not("mount_at", "is", null).neq("status", "lost").gte("mount_at", from)
      .order("mount_at", { ascending: true }).limit(200);
    const eids = [...new Set((jobs || []).map((j: any) => j.estimator_id).filter(Boolean))];
    const { data: ests } = eids.length ? await sb.from("potolki_estimators").select("id,name").in("id", eids) : { data: [] };
    const en = new Map((ests || []).map((e: any) => [e.id, e.name]));
    for (const j of (jobs || []) as any[]) { j.estimator = en.get(j.estimator_id) || null; delete j.estimator_id; }
    return json({ team, jobs: jobs || [] });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
