// ИИ-аналитик для владельца: отвечает на вопросы по клиентам и воронке (потолки).
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const tempOf = (l: any) => l.temp || (["ready", "measure"].includes(l.status) || l.priority === "hot" ? "hot" : l.status === "done" || l.priority === "warm" ? "remind" : "info");
const GROUP: Record<string, string> = { hot: "Замер назначен", remind: "Напомнить", info: "Интересуется" };
const STAT: Record<string, string> = { new: "бот собирает данные", ready: "у сметчика", measure: "замер назначен", done: "замер проведён", deal: "договор", lost: "отказ" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json();
    const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code,company,catalog").eq("id", 1).single();
    const code = String(b.code || "");
    if (!code || (code !== s?.access_code && code !== s?.staff_code)) return json({ error: "Неверный код" }, 401);
    const q = String(b.question || "").trim().slice(0, 600);
    if (!q) throw new Error("Задайте вопрос");
    const { data: ai } = await sb.rpc("potolki_ai");
    if (!ai?.api_key) throw new Error("ИИ не настроен");
    const { data: all } = await sb.from("potolki_leads").select("*").order("last_at", { ascending: false }).limit(250);
    const leads = (all || []).filter((l: any) => l.tg_username !== "test_crm");
    const ids = leads.slice(0, 60).map((l: any) => l.id);
    const last: Record<number, string[]> = {};
    if (ids.length) {
      const { data: ms } = await sb.from("potolki_messages").select("lead_id,role,text").in("lead_id", ids).neq("role", "system").order("id", { ascending: false }).limit(500);
      for (const m of ms || []) { (last[m.lead_id] ||= []); if (last[m.lead_id].length < 3) last[m.lead_id].push(`${m.role === "client" ? "клиент" : m.role === "manager" ? "сотрудник" : "бот"}: ${String(m.text).replace(/\s+/g, " ").slice(0, 110)}`); }
    }
    const cnt = (f: (l: any) => boolean) => leads.filter(f).length;
    const fun = { написали: leads.length, бот_собрал_данные: cnt((l) => l.status !== "new"), замер_назначен: cnt((l) => ["measure", "done", "deal"].includes(l.status)), замер_проведён: cnt((l) => ["done", "deal"].includes(l.status)), договор: cnt((l) => l.status === "deal"), отказ: cnt((l) => l.status === "lost") };
    const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
    const rows = leads.map((l: any) => ({ id: l.id, имя: l.name || l.tg_username || l.phone || "—", тел: l.phone, список: GROUP[tempOf(l)], статус: STAT[l.status], бот: l.bot_on ? "вкл" : "выкл", дата_связи: l.next_at, замер: l.measure_at, площадь: l.area_m2 || l.area_text, район: [l.district, l.address].filter(Boolean).join(", "), стадия: l.stage, монтаж: l.when_text, создан: String(l.created_at).slice(0, 10), активность: String(l.last_at).slice(0, 16), заметка: l.note, переписка: last[l.id] }));
    const system = `Ты — ИИ-аналитик CRM компании «${s?.company || ""}» (натяжные потолки). Отвечаешь владельцу по-русски, коротко и простыми словами: 2–6 предложений или короткий список. Опирайся только на данные ниже, ничего не выдумывай, если данных не хватает — так и скажи. Называй клиентов по имени. Сегодня ${today} (Алматы). Списки в CRM: «Замер назначен» (клиент договорился о замере на определённую дату, замер ещё впереди, а не идёт прямо сейчас), «Напомнить», «Интересуется»; клиенты, которые пишут боту, но ещё не отнесены вручную, идут в «Интересуется».\n\nВоронка: ${JSON.stringify(fun)}\n\nКлиенты (новые сверху): ${JSON.stringify(rows)}`;
    const hist = (Array.isArray(b.history) ? b.history : []).slice(-6).map((h: any) => ({ role: h.role === "assistant" ? "assistant" : "user", content: String(h.text || "").slice(0, 800) }));
    while (hist.length && hist[0].role !== "user") hist.shift();
    const messages = [...hist, { role: "user", content: q }];
    const deepseek = /^deepseek/i.test(ai.model);
    const r = await fetch(deepseek ? "https://api.deepseek.com/anthropic/v1/messages" : "https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: ai.model, max_tokens: 2000, system, messages }) });
    const j = await r.json();
    if (!r.ok) throw new Error(`ИИ ${r.status}`);
    await sb.from("potolki_usage").insert({ lead_id: null, input_tokens: j.usage?.input_tokens || 0, output_tokens: j.usage?.output_tokens || 0 });
    const text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
    if (!text) console.error("ai empty", j.stop_reason, JSON.stringify((j.content || []).map((c: any) => c.type)));
    return json({ answer: text || `Не получилось ответить (${j.stop_reason || "?"}), попробуйте переформулировать.` });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
