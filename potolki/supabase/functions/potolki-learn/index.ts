// Самообучение бота (потолки): ответ сотрудника на вопрос, который бот передал человеку, сохраняется как знание (обобщённый вопрос+ответ, без личных данных),
// хранится в приватном бакете potolki-kb/kb.json и подмешивается в ai_rules (блок между маркерами), поэтому бот использует его в похожих случаях.
// Режимы: {sweep:true} (webhook_secret или code), {op:list|save|delete, code=владелец}.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const BUCKET = "potolki-kb", FILE = "kb.json";
const START = "\n\n### ВЫУЧЕНО ИЗ ОТВЕТОВ СОТРУДНИКОВ (обновляется автоматически; править: Настройки → «Чему научился бот»)\n";
const END = "\n### КОНЕЦ ВЫУЧЕННОГО";
type Item = { id: string; q: string; a: string; src: string; at: string };
async function loadKb(): Promise<Item[]> {
  const { data, error } = await sb.storage.from(BUCKET).download(FILE);
  if (error || !data) return [];
  try { return JSON.parse(await data.text()).items || []; } catch { return []; }
}
async function saveKb(items: Item[]) {
  const { data: bs } = await sb.storage.listBuckets();
  if (!(bs || []).some((b: any) => b.name === BUCKET)) await sb.storage.createBucket(BUCKET, { public: false });
  await sb.storage.from(BUCKET).upload(FILE, new Blob([JSON.stringify({ items })], { type: "application/json" }), { upsert: true, contentType: "application/json" });
  // пересобрать блок в ai_rules
  const { data: s } = await sb.from("potolki_settings").select("ai_rules").eq("id", 1).single();
  let rules = String(s?.ai_rules || "");
  const a = rules.indexOf(START.trim().slice(0, 30));
  if (a >= 0) { const e = rules.indexOf(END.trim(), a); rules = (rules.slice(0, a) + (e >= 0 ? rules.slice(e + END.trim().length) : "")).replace(/\s+$/, ""); }
  const last = items.slice(-40);
  if (last.length) rules += START + "Если вопрос клиента похож на один из этих, отвечай по смыслу так же (не выдумывай сверх написанного):\n" + last.map((i) => `- Вопрос: ${i.q}\n  Ответ: ${i.a}`).join("\n") + END;
  await sb.from("potolki_settings").update({ ai_rules: rules }).eq("id", 1);
}
async function generalize(ai: any, q: string, a: string) {
  const system = `Ты помогаешь боту натяжных потолков учиться на ответах сотрудников. Даны вопрос клиента и ответ сотрудника. Если из них можно сделать ПОЛЕЗНОЕ ЗНАНИЕ для будущих клиентов (общий вопрос о товаре, сроках, гарантии, оплате, условиях и т.п. и общий ответ), верни обобщённый вопрос и ответ. УБЕРИ личные данные: имена, телефоны, адреса, конкретные даты и время для этого клиента, суммы только этого заказа. Если ответ касается только этого клиента (договорились о времени, адрес, «перезвоню») или смысла нет, верни learn:false. Пиши на языке ответа сотрудника, коротко (вопрос до 150 знаков, ответ до 350). Ответь ТОЛЬКО JSON: {"learn":true|false,"q":"...","a":"..."}`;
  const deepseek = /^deepseek/i.test(ai.model);
  const r = await fetch(deepseek ? "https://api.deepseek.com/anthropic/v1/messages" : "https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": ai.api_key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: ai.model, max_tokens: 1500, system, messages: [{ role: "user", content: `Вопрос клиента: ${q}\nОтвет сотрудника: ${a}` }] }) });
  const j = await r.json();
  if (!r.ok) throw new Error("ИИ " + r.status);
  const text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("нет JSON");
  return { out: JSON.parse(m[0]), usage: j.usage };
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const { data: s } = await sb.from("potolki_settings").select("access_code,staff_code,webhook_secret").eq("id", 1).single();
  const b = await req.json().catch(() => ({}));
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const owner = !!b.code && b.code === s?.access_code;
  const anyCode = owner || (!!b.code && !!s?.staff_code && b.code === s.staff_code);
  if (!s || !(auth === s.webhook_secret || anyCode)) return json({ ok: false }, 401);
  try {
    if (b.op === "list") return json({ ok: true, items: await loadKb() });
    if (b.op === "save" || b.op === "delete") {
      if (!owner) return json({ error: "Только владелец" }, 403);
      let items = await loadKb();
      if (b.op === "delete") items = items.filter((i) => i.id !== b.id);
      else {
        const q = String(b.q || "").trim().slice(0, 300), a = String(b.a || "").trim().slice(0, 800);
        if (!q || !a) throw new Error("Заполните вопрос и ответ");
        const ex = b.id ? items.find((i) => i.id === b.id) : null;
        if (ex) { ex.q = q; ex.a = a; } else items.push({ id: crypto.randomUUID().slice(0, 8), q, a, src: "вручную", at: new Date().toISOString().slice(0, 10) });
      }
      await saveKb(items);
      return json({ ok: true, items });
    }
    if (!b.sweep) return json({ error: "unknown" }, 400);
    const { data: ai } = await sb.rpc("potolki_ai");
    if (!ai?.api_key) return json({ ok: false, error: "ИИ не настроен" });
    const since = new Date(Date.now() - 14 * 864e5).toISOString();
    const { data: calls } = await sb.from("potolki_messages").select("id,lead_id").eq("role", "system").like("text", "Бот позвал менеджера%").gte("created_at", since).order("id", { ascending: false }).limit(30);
    let items: Item[] | null = null, learned = 0, used = 0;
    const out: unknown[] = [];
    for (const c of calls || []) {
      if (used >= 2) break;
      const { data: ms } = await sb.from("potolki_messages").select("id,role,text").eq("lead_id", c.lead_id).order("id").limit(400);
      const all = ms || [];
      const idx = all.findIndex((m: any) => m.id === c.id);
      const after: any[] = [];
      for (const m of all.slice(idx + 1)) { if (m.role === "client") break; if (m.role === "manager" && !/^[📎🎤📷]/.test(m.text)) after.push(m); }
      if (!after.length) continue;
      const mark = `learn-ai:${after[0].id}`;
      if (all.some((m: any) => m.role === "system" && m.text === mark)) continue;
      const before = all.slice(0, idx).filter((m: any) => m.role === "client").slice(-2).map((m: any) => m.text).join(" / ");
      if (!before) continue;
      used++;
      await sb.from("potolki_messages").insert({ lead_id: c.lead_id, role: "system", text: mark });
      try {
        const { out: r, usage } = await generalize(ai, before.slice(0, 600), after.map((m: any) => m.text).join(" ").slice(0, 1200));
        await sb.from("potolki_usage").insert({ lead_id: c.lead_id, input_tokens: usage?.input_tokens || 0, output_tokens: usage?.output_tokens || 0 });
        if (r.learn && r.q && r.a) {
          items ||= await loadKb();
          if (!items.some((i) => i.q === r.q)) { items.push({ id: crypto.randomUUID().slice(0, 8), q: String(r.q).slice(0, 300), a: String(r.a).slice(0, 800), src: "сотрудник", at: new Date().toISOString().slice(0, 10) }); learned++; }
        }
        out.push({ lead: c.lead_id, learn: !!r.learn });
      } catch (e) { out.push({ lead: c.lead_id, error: String(e).slice(0, 80) }); }
    }
    if (learned && items) await saveKb(items);
    return json({ ok: true, learned, results: out });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
});
