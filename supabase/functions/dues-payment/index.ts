const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const env = (key: string) => Deno.env.get(key) || "";
function getAdminKey() {
  const keys = env("SUPABASE_SECRET_KEYS");
  if (keys) {
    try { const parsed = JSON.parse(keys); if (parsed.default) return parsed.default; } catch { /* use legacy env below */ }
  }
  return env("SUPABASE_SERVICE_ROLE_KEY");
}
function settings() {
  const amountGhs = Number(env("DUES_AMOUNT_GHS"));
  const periodLabel = env("DUES_PERIOD_LABEL");
  if (!Number.isFinite(amountGhs) || amountGhs <= 0 || !periodLabel || !env("PAYSTACK_SECRET_KEY") || !env("APP_URL") || !env("SUPABASE_URL") || !getAdminKey()) return null;
  return { amountGhs, amountPesewas: Math.round(amountGhs * 100), periodLabel };
}
function dbHeaders() {
  const key = getAdminKey();
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}
async function verifyAndSave(reference: string) {
  const base = env("SUPABASE_URL");
  const lookup = await fetch(`${base}/rest/v1/pensawatico_dues_payments?reference=eq.${encodeURIComponent(reference)}&select=reference,amount_pesewas,status`, { headers: dbHeaders() });
  if (!lookup.ok) throw new Error("Could not find this dues payment record.");
  const records = await lookup.json();
  const record = records[0];
  if (!record) return { status: "unknown" };
  if (record.status === "paid") return { status: "paid" };
  const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, { headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` } });
  const result = await response.json();
  if (!response.ok || !result.status) throw new Error("Paystack could not verify this payment yet.");
  const tx = result.data;
  if (tx.reference !== reference || tx.currency !== "GHS" || Number(tx.amount) !== Number(record.amount_pesewas)) throw new Error("The payment details did not match the dues record.");
  if (tx.status !== "success") {
    if (["failed", "abandoned"].includes(tx.status)) {
      await fetch(`${base}/rest/v1/pensawatico_dues_payments?reference=eq.${encodeURIComponent(reference)}`, { method: "PATCH", headers: { ...dbHeaders(), Prefer: "return=minimal" }, body: JSON.stringify({ status: "failed" }) });
    }
    return { status: tx.status || "pending" };
  }
  const saved = await fetch(`${base}/rest/v1/pensawatico_dues_payments?reference=eq.${encodeURIComponent(reference)}`, { method: "PATCH", headers: { ...dbHeaders(), Prefer: "return=minimal" }, body: JSON.stringify({ status: "paid", payment_channel: tx.channel || null, paid_at: tx.paid_at || new Date().toISOString() }) });
  if (!saved.ok) throw new Error("Verified payment could not be saved to the church records.");
  return { status: "paid" };
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const config = settings();
  if (!config) return json({ error: "Dues payments are not configured yet." }, 503);
  if (req.method === "GET") return json({ amountGhs: config.amountGhs, periodLabel: config.periodLabel, currency: "GHS" });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    const body = await req.json();
    if (body.action === "verify") {
      const reference = String(body.reference || "").trim();
      if (!/^[A-Za-z0-9.=-]{6,80}$/.test(reference)) return json({ error: "Invalid payment reference." }, 400);
      return json(await verifyAndSave(reference));
    }
    if (body.action !== "initialize") return json({ error: "Unknown payment action." }, 400);
    const fullName = String(body.fullName || "").trim().slice(0, 100);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 150);
    const phone = String(body.phone || "").trim().slice(0, 30);
    const period = String(body.period || "").trim();
    if (fullName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return json({ error: "Enter your name, a valid email, and the month you are paying for." }, 400);
    const base = env("SUPABASE_URL");
    const existing = await fetch(`${base}/rest/v1/pensawatico_dues_payments?member_email=eq.${encodeURIComponent(email)}&dues_period=eq.${encodeURIComponent(period)}&status=eq.paid&select=reference`, { headers: dbHeaders() });
    if (!existing.ok) throw new Error("Could not check your existing dues record.");
    if ((await existing.json()).length) return json({ error: "Dues for this month are already recorded as paid." }, 409);
    const reference = `PEN-${crypto.randomUUID()}`;
    const base = env("SUPABASE_URL");
    const inserted = await fetch(`${base}/rest/v1/pensawatico_dues_payments`, { method: "POST", headers: { ...dbHeaders(), Prefer: "return=minimal" }, body: JSON.stringify({ reference, member_name: fullName, member_email: email, member_phone: phone, dues_period: period, amount_pesewas: config.amountPesewas, currency: "GHS", status: "pending" }) });
    if (!inserted.ok) throw new Error("Could not create a dues payment record. Run the dues payment setup SQL first.");
    const appUrl = new URL(env("APP_URL")); appUrl.search = ""; appUrl.hash = "";
    const initialized = await fetch("https://api.paystack.co/transaction/initialize", { method: "POST", headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`, "Content-Type": "application/json" }, body: JSON.stringify({ email, amount: config.amountPesewas, currency: "GHS", reference, callback_url: appUrl.toString(), channels: ["card", "mobile_money"], metadata: { member_name: fullName, member_phone: phone, dues_period: period } }) });
    const checkout = await initialized.json();
    if (!initialized.ok || !checkout.status || !checkout.data?.authorization_url) {
      await fetch(`${base}/rest/v1/pensawatico_dues_payments?reference=eq.${encodeURIComponent(reference)}`, { method: "PATCH", headers: { ...dbHeaders(), Prefer: "return=minimal" }, body: JSON.stringify({ status: "failed" }) });
      throw new Error(checkout.message || "Paystack could not start checkout.");
    }
    return json({ authorizationUrl: checkout.data.authorization_url, reference });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Could not start payment." }, 400);
  }
});