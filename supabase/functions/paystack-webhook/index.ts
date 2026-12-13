const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const env = (key: string) => Deno.env.get(key) || "";
function getAdminKey() {
  const keys = env("SUPABASE_SECRET_KEYS");
  if (keys) { try { const parsed = JSON.parse(keys); if (parsed.default) return parsed.default; } catch { /* use legacy env below */ } }
  return env("SUPABASE_SERVICE_ROLE_KEY");
}
function toHex(bytes: ArrayBuffer) { return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join(""); }
async function hmac(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
function equal(a: string, b: string) {
  if (a.length !== b.length) return false;
  let mismatch = 0; for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}
function dbHeaders() { const key = getAdminKey(); return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" }; }
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const raw = await req.text();
  const modern = req.headers.get("paystack-signature") || "";
  const legacy = req.headers.get("x-paystack-signature") || "";
  let valid = false;
  if (modern) {
    const secret = env("PAYSTACK_WEBHOOK_SECRET");
    const values = modern.split(",").map((part) => part.trim());
    const timestamp = values.find((part) => part.startsWith("t="))?.slice(2) || "";
    const timestampNumber = Number(timestamp);
    if (secret && timestamp && Number.isFinite(timestampNumber) && Math.abs(Date.now() / 1000 - timestampNumber) <= 300) {
      const signature = await hmac(secret, `${timestamp}.${raw}`);
      valid = values.filter((part) => part.startsWith("v1=")).some((part) => {
        const received = part.slice(3).split(":").at(-1) || "";
        return /^[0-9a-f]{128}$/i.test(received) && equal(signature, received.toLowerCase());
      });
    }
  } else if (legacy && env("PAYSTACK_SECRET_KEY")) {
    const signature = await hmac(env("PAYSTACK_SECRET_KEY"), raw);
    valid = /^[0-9a-f]{128}$/i.test(legacy) && equal(signature, legacy.toLowerCase());
  }
  if (!valid) return json({ error: "Invalid Paystack signature." }, 401);
  let event: any;
  try { event = JSON.parse(raw); } catch { return json({ error: "Invalid event body." }, 400); }
  if (event.event !== "charge.success" || !event.data?.reference) return json({ received: true });
  try {
    const reference = String(event.data.reference);
    const key = getAdminKey();
    if (!key || !env("SUPABASE_URL") || !env("PAYSTACK_SECRET_KEY")) throw new Error("Payment secrets are missing.");
    const base = env("SUPABASE_URL");
    const lookup = await fetch(`${base}/rest/v1/pensawatico_dues_payments?reference=eq.${encodeURIComponent(reference)}&select=reference,amount_pesewas,status`, { headers: dbHeaders() });
    if (!lookup.ok) throw new Error("Could not find dues payment.");
    const records = await lookup.json(); const record = records[0];
    if (!record) return json({ received: true });
    if (record.status === "paid") return json({ received: true });
    const verification = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, { headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` } });
    const result = await verification.json(); const tx = result.data;
    if (!verification.ok || !result.status || tx?.status !== "success" || tx.reference !== reference || tx.currency !== "GHS" || Number(tx.amount) !== Number(record.amount_pesewas)) throw new Error("Transaction verification did not match the dues record.");
    const saved = await fetch(`${base}/rest/v1/pensawatico_dues_payments?reference=eq.${encodeURIComponent(reference)}`, { method: "PATCH", headers: { ...dbHeaders(), Prefer: "return=minimal" }, body: JSON.stringify({ status: "paid", payment_channel: tx.channel || null, paid_at: tx.paid_at || new Date().toISOString() }) });
    if (!saved.ok) throw new Error("Could not save payment status.");
    return json({ received: true });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Could not process event." }, 500);
  }
});
