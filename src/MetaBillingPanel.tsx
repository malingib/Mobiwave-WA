import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, CreditCard, RefreshCw } from "lucide-react";
import { supabase } from "./lib/supabase";

type MetaBillingResponse = {
  ok: true;
  checked_at: string;
  account: {
    id: string;
    name: string | null;
    currency: string | null;
    primary_funding_reference_present: boolean;
    payment_configurations_status: "available" | "unavailable";
    payment_configurations_count: number | null;
    marketing_messages_lite_api_status: string | null;
    marketing_messages_onboarding_status: string | null;
  };
  spend: {
    status: "available" | "no_data" | "cost_unavailable" | "unavailable";
    period_start: string;
    period_end: string;
    currency: string | null;
    approximate: true;
    total_cost: number | null;
    delivered_volume: number | null;
    message: string;
  };
  balance: { available: false; status: "not_exposed_by_graph_api"; message: string };
  billing_model: { value: null; status: "not_reported"; message: string };
  notice: string;
};

function readableStatus(value: string | null): string {
  if (!value) return "Not reported by Meta";
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function MetaBillingPanel({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const [data, setData] = useState<MetaBillingResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestIdRef = useRef(0);
  const activeTenantIdRef = useRef(tenantId);
  activeTenantIdRef.current = tenantId;

  useEffect(() => {
    requestIdRef.current += 1;
    setData(null);
    setError("");
    setLoading(false);
  }, [tenantId, canManage]);

  const refresh = useCallback(async () => {
    if (!supabase || !canManage || loading) return;
    const requestId = ++requestIdRef.current;
    const requestedTenantId = tenantId;
    setLoading(true);
    setError("");
    try {
      const { data: result, error: invokeError } = await supabase.functions.invoke("meta-billing-status", {
        body: { tenant_id: requestedTenantId },
      });
      if (invokeError) {
        let detail = invokeError.message || "Meta billing information could not be checked.";
        try {
          const context = (invokeError as any).context;
          if (context && typeof context.json === "function") {
            const payload = await context.json();
            if (typeof payload?.error === "string") detail = payload.error;
          }
        } catch { /* retain the safe SDK message */ }
        throw new Error(detail);
      }
      if (!result?.ok || !result?.account || !result?.balance) {
        throw new Error(typeof result?.error === "string" ? result.error : "Meta returned an incomplete billing response. No balance has been assumed.");
      }
      if (requestId !== requestIdRef.current || activeTenantIdRef.current !== requestedTenantId) return;
      setData(result as MetaBillingResponse);
    } catch (cause) {
      if (requestId === requestIdRef.current && activeTenantIdRef.current === requestedTenantId) {
        setError(cause instanceof Error ? cause.message : "Meta billing information could not be checked.");
      }
    } finally {
      if (requestId === requestIdRef.current && activeTenantIdRef.current === requestedTenantId) setLoading(false);
    }
  }, [tenantId, canManage, loading]);

  return <section className="panel form-panel" id="integration-meta-billing">
    <div className="integration-head">
      <div className="integration-logo"><CreditCard size={22}/></div>
      <div><strong>Meta Billing</strong><p>Your WhatsApp account's payments and balances are managed directly by Meta</p></div>
      <a className="secondary-button compact" href="https://business.facebook.com/billing_hub" target="_blank" rel="noopener noreferrer">
        <CreditCard size={15}/>Manage on Meta
      </a>
      <button type="button" className="secondary-button compact" onClick={() => void refresh()} disabled={!canManage || loading}>
        <RefreshCw size={15}/>{loading ? "Checking…" : data ? "Refresh" : "Check Meta"}
      </button>
    </div>
    {!canManage && <p className="muted small">Only workspace owners and admins can retrieve Meta billing details.</p>}
    {error && <div className="inline-notice" role="alert"><AlertCircle size={16}/> {error}</div>}
    <div className="privacy-note"><CreditCard size={17}/><div><strong>Payments stay in your Meta account</strong><p>Add or change the payment method, review available balance or outstanding charges, make payments, and download invoices in Meta Billing &amp; payments. Sign in with an account that has financial permissions for the WhatsApp account connected to this workspace.</p><a href="https://business.facebook.com/billing_hub" target="_blank" rel="noopener noreferrer">Open Meta Billing &amp; payments ↗</a></div></div>
    {!data && !error && <p className="muted small">The optional check below displays only billing configuration and usage data that Meta makes available to this integration. It cannot add funds, make payments, change payment methods or confirm that an invoice is paid.</p>}
    {data && <>
      <div className="form-grid">
        <div className="field"><span className="field-label">Billing currency</span><strong>{data.account.currency || "Not reported"}</strong></div>
        <div className="field"><span className="field-label">Funding reference</span><strong>{data.account.primary_funding_reference_present ? "Present in Meta" : "Not reported by Meta"}</strong><small className="muted small">Not proof of sufficient funds or successful payment.</small></div>
        <div className="field"><span className="field-label">Payment configurations</span><strong>{data.account.payment_configurations_status === "available" ? String(data.account.payment_configurations_count ?? 0) + " returned" : "Unavailable"}</strong><small className="muted small">Meta Graph API response</small></div>
        <div className="field"><span className="field-label">Marketing Messages Lite</span><strong>{readableStatus(data.account.marketing_messages_lite_api_status)}</strong></div>
        <div className="field"><span className="field-label">Messaging-account onboarding</span><strong>{readableStatus(data.account.marketing_messages_onboarding_status)}</strong></div>
        <div className="field"><span className="field-label">Estimated Meta charges this month</span><strong>{data.spend.status === "available" && data.spend.total_cost !== null ? (() => { try { return new Intl.NumberFormat("en", { style: "currency", currency: data.spend.currency || "USD" }).format(data.spend.total_cost); } catch { return (data.spend.currency || "") + " " + data.spend.total_cost.toFixed(2); } })() : data.spend.status === "no_data" ? "No pricing rows" : "Unavailable from Meta"}</strong><small className="muted small">{data.spend.delivered_volume === null ? "Message volume not returned" : data.spend.delivered_volume.toLocaleString() + " delivered message(s)"} · approximate pricing analytics</small></div>
        <div className="field"><span className="field-label">Available Meta balance</span><strong>Not available from this API</strong><small className="muted small">No balance value is inferred or shown as zero.</small></div>
      </div>
      <div className="privacy-note"><CheckCircle2 size={17}/><div><strong>Meta account check completed</strong><p>{data.notice}</p><small className="muted small">Checked {new Date(data.checked_at).toLocaleString()}</small></div></div>
      <p className="muted small">{data.spend.message} {data.balance.message} {data.billing_model.message} Pricing analytics are estimates, not a receipt or proof of payment. Manage all actual payments, top-ups, payment methods, balances and invoices directly in Meta.</p>
    </>}
  </section>;
}
