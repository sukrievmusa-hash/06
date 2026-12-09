// Авто-этап клиента (потолки): по смыслу переписки ИИ ставит «Замер назначен» / «Напомнить» / «Интересуется» (temp + next_at).
// Не трогает сделки/отказы, не перебивает ручные правки сотрудника, не понижает этап без причины. Вызов: {sweep:true} (webhook_secret или code).
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
const tempOf = (l: any) => l.temp || (["ready", "measure"].includes(l.status) || l.priority === "hot" ? "hot" : l.status === "done" || l.priority === "warm" ? "remind" : "info");
const NAME: Record<string, string> = { hot: "Замер назначен", remind: "Напомнить", info: "Интересуется" };
const TO: Record<string, string> = { measure: "hot", remind: "remind", info: "info" };
const FROM: Record<string, string> = { hot: "measure", remind: "remind", info: "info" };
async function classify(ai: any, today: string, cur: string, curDate: string | null, dialog: string) {
  const system = `Ты определяешь этап клиента натяжных потолков по переписке. Сегодня ${today} (Алматы). Текущий этап: ${cur}${curDate ? ", дата " + curDate : ""}.
Этапы:
- measure: клиент ДОГОВОРИЛСЯ о замере на конкретную дату/день (замер ещё впереди). Нужна дата.
- remind: клиент просит подождать, «подумаю», «позже», «после праздников», «через неделю», пока не готов, или ушёл без ответа, но интерес был; нужна дата, когда напомнить.
- info: просто интересуется, спрашивает цену/информацию, нет договорённости и нет просьбы подождать.
- keep: данных мало, оставить как есть.
Правила: не понижай этап без явной причины (если замер уже назначен и клиент не отменял, оставь measure/keep). Если клиент отменил замер или отказался перенести, поставь remind или info. Дату считай от сегодняшней (завтра, в пятницу, через неделю, в январе = 1 января). Если даты нет, date null.
Ответь ТОЛЬКО JSON: {"stage":"measure|remind|info|keep","date":"YYYY-MM-DD или null","reason":"до 8 слов по-русски"}`;
  const deepseek = /^deepseek/i.test(ai.model);
  const r = await fetch(deepseek ? "https://api.deepseek.com/anthropic/v1/messages" : "https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: ai.model, max_tokens: 1500, system, messages: [{ role: "user", content: dialog }] }) });
  const j = await r.json();
  if (!r.ok) throw new Error("ИИ " + r.status);
  const text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("нет JSON");
  return { out: JSON.parse(m[0]), usage: j.usage };
}
Deno.serve(async (req) => {
  const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code,webhook_secret").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const okCode = b.code && (b.code === s?.access_code || (s?.staff_code && b.code === s.staff_code));
  if (!s || !(auth === s.webhook_secret || okCode)) return json({ ok: false }, 401);
  const { data: ai } = await sb.rpc("potolki_ai");
  if (!ai?.api_key) return json({ ok: false, error: "ИИ не настроен" });
  const since = new Date(Date.now() - 3 * 864e5).toISOString();
  let q = sb.from("potolki_leads").select("*").not("status", "in", "(deal,lost)").gte("last_at", since).order("last_at", { ascending: false }).limit(20);
  if (b.lead_id) q = sb.from("potolki_leads").select("*").eq("id", b.lead_id);
  const { data: leads } = await q;
  const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const res: unknown[] = [];
  let used = 0;
  for (const l of (leads || []).filter((x: any) => x.tg_username !== "test_crm" || b.lead_id)) {
    if (used >= 3) break;
    const { data: ms } = await sb.from("potolki_messages").select("id,role,text,created_at").eq("lead_id", l.id).order("id", { ascending: false }).limit(40);
    const all = ms || [];
    const chat = all.filter((m: any) => m.role !== "system");
    const lastClient = chat.find((m: any) => m.role === "client");
    if (!lastClient) continue;
    const marker = all.find((m: any) => m.role === "system" && /^stage-ai:/.test(m.text));
    if (marker && Number(String(marker.text).split(":")[1]) >= lastClient.id) continue;
    used++;
    const { data: sr } = await sb.from("potolki_messages").select("text").eq("lead_id", l.id).eq("role", "system").like("text", "stage-set:%").order("id", { ascending: false }).limit(1);
    const setRow = sr?.[0];
    const [, setTemp, setDate] = setRow ? String(setRow.text).split(":") : [];
    const human = l.temp && (!setRow || l.temp !== setTemp || (l.next_at || "") !== (setDate || ""));
    const cur = tempOf(l);
    const dialog = chat.slice(0, 14).reverse().map((m: any) => `${m.role === "client" ? "клиент" : m.role === "manager" ? "сотрудник" : "бот"}: ${String(m.text).replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
    try {
      const { out, usage } = await classify(ai, today, FROM[cur], l.next_at, dialog);
      await sb.from("potolki_usage").insert({ lead_id: l.id, input_tokens: usage?.input_tokens || 0, output_tokens: usage?.output_tokens || 0 });
      let applied: string | null = null;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(out.date)) && out.date >= today ? out.date : null;
      const to = TO[out.stage];
      if (to && !human && !(cur === "hot" && to === "info") && !(to === "hot" && !date) && !(to === cur && (!date || date === l.next_at))) {
        const patch: Record<string, unknown> = { temp: to };
        if (date) patch.next_at = date;
        await sb.from("potolki_leads").update(patch).eq("id", l.id);
        await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `stage-set:${to}:${date || l.next_at || ""}` });
        await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `ИИ перенёс клиента: «${NAME[to]}»${date ? ", " + date : ""} (${String(out.reason || "").slice(0, 60)})` });
        applied = to;
      }
      await sb.from("potolki_messages").insert({ lead_id: l.id, role: "system", text: `stage-ai:${lastClient.id}` });
      res.push({ id: l.id, stage: out.stage, date: out.date, applied, human: !!human });
    } catch (e) { res.push({ id: l.id, error: String(e).slice(0, 80) }); }
  }
  return json({ ok: true, results: res });
});
