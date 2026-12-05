import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { User } from "@supabase/supabase-js";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CircleDollarSign,
  CreditCard,
  Database,
  History,
  LoaderCircle,
  LogOut,
  Menu,
  MessageCircle,
  RefreshCw,
  Receipt,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { supabase } from "./lib/supabase";
import { withTimeout } from "./lib/runtime.js";
import { Brand, Empty, KpiCard, Modal, useConfirm } from "./components/ui";
import PlatformBilling from "./PlatformBilling";

type PlatformTenant = {
  tenant_id: string;
  name: string;
  slug: string;
  created_at: string;
  member_count: number | string;
  contact_count: number | string;
  open_conversation_count: number | string;
  campaign_count: number | string;
  approved_template_count: number | string;
  message_count_30d: number | string;
  last_message_at: string | null;
  whatsapp_connected: boolean;
  whatsapp_verified: boolean;
  display_phone_number: string | null;
  is_member: boolean;
};

type TenantMember = { user_id: string; role: string; name: string; email: string; created_at: string; last_sign_in_at: string | null; pending: boolean };

type TenantProfileDraft = {
  name: string; companyName: string; businessType: string; countryCode: string; website: string; contactPhone: string;
};

type TenantDetail = {
  tenant: { id: string; name: string; slug: string; created_at: string; company_name: string | null; business_type: string | null; country_code: string | null; website: string | null; contact_phone: string | null };
  admin?: { billing_exempt: boolean; is_demo: boolean };
  admin_audit?: Array<{ action: string; created_at: string }>;
  counts: {
    members: number; contacts: number; opted_in: number; open_conversations: number;
    campaigns: number; approved_templates: number; messages_30d: number;
    outcome_unknown_30d: number; last_message_at: string | null;
  };
  integration: {
    connected: boolean; verified: boolean; enabled: boolean;
    display_phone_number: string | null; verified_name: string | null;
    last_error_code: string | null; last_health_check_at: string | null;
    messaging_limit_tier: string | null; quality_rating: string | null;
  };
  delivery_health: { queued: number; failed: number; dead: number; oldest_pending_at: string | null };
  meta_events: { pending: number; dead_letter: number };
  alerts: Array<{ id: string; category: string; severity: string; title: string; created_at: string; read_at: string | null; entity_id: string | null }>;
  recent_deliveries: Array<{ id: string; event_type: string; status: string; attempt_count: number; response_status: number | null; created_at: string }>;
  plan?: { status: string | null; tier_name: string | null; currency: string | null; monthly_price_minor: number | null; starts_on: string | null; ends_on: string | null };
  billing?: { open_invoices: number; outstanding_minor: number; paid_minor: number };
  mpesa?: { configured: boolean; environment: string | null; recent: Array<{ id: string; amount: number; status: string; result_description: string | null; created_at: string }> };
};

type SystemHealth = {
  generated_at: string;
  cron_jobs: Array<{ jobname: string; schedule: string; active: boolean; last_status: string | null; last_start: string | null; last_end: string | null; last_message: string }>;
  queues: {
    meta_events_pending: number; meta_events_dead: number;
    webhook_queued: number; webhook_failed: number; webhook_dead: number;
    oldest_webhook_at: string | null; send_attempts_stuck: number;
    messages_outcome_unknown_7d: number;
  };
  billing: { open_invoices: number; overdue_invoices: number; tenants_without_plan: number; tenants_disconnected: number };
  dunning: { pending: number; failed_7d: number };
};

type AuditLog = {
  total: number;
  offset: number;
  limit: number;
  entries: Array<{ id: number; action: string; entity_type: string; entity_id: string; details: Record<string, unknown>; created_at: string; actor_email: string | null }>;
};

type PlatformSection = "clients" | "health" | "audit" | "billing";

type PlatformConsoleProps = {
  user: User;
  role: string;
  hasClientWorkspace: boolean;
  clientWorkspaceHref?: string;
  onSignOut: () => void;
};

function count(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatCount(value: number | string | null | undefined) {
  return new Intl.NumberFormat("en-KE").format(count(value));
}

function formatDate(value: string | null | undefined) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not recorded" : date.toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" });
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not recorded"
    : date.toLocaleString("en-KE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatMoney(minor: number | string | null | undefined, currency = "KES") {
  return new Intl.NumberFormat("en-KE", {
    style: "currency", currency, maximumFractionDigits: 2,
  }).format(count(minor) / 100);
}

function plural(value: number, singular: string, pluralForm = `${singular}s`) {
  return `${formatCount(value)} ${value === 1 ? singular : pluralForm}`;
}

function relativeTime(value: string | null) {
  if (!value) return "No messages yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

function roleLabel(role: string) {
  if (role === "owner") return "Owner";
  if (role === "admin") return "Admin";
  if (role === "support") return "Support";
  return role ? role.charAt(0).toUpperCase() + role.slice(1) : "Member";
}

function connectionLabel(tenant: PlatformTenant) {
  if (tenant.whatsapp_connected) return "Connected";
  if (tenant.whatsapp_verified) return "Verified";
  return "Not connected";
}

/* RPCs return JSONB objects; a failed or unexpected shape must not be treated
   as real data. */
function asObject<T>(value: unknown): T | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as T : null;
}

/* The shared Status map is domain-oriented (message states), so operational
   vocabulary needs its own mapping instead of silently falling back to neutral. */
const SEVERITY_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  info: "neutral",
  warning: "warning",
  error: "danger",
  critical: "danger",
};

function severityTone(severity: string) {
  return SEVERITY_TONE[severity.toLowerCase()] ?? "neutral";
}

function jobTone(status: string | null) {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  return "neutral";
}

function Pill({ tone, label }: { tone: "success" | "warning" | "danger" | "neutral"; label: string }) {
  return (
    <span className={"status-pill " + tone}>
      <span />
      {label.replaceAll("_", " ")}
    </span>
  );
}

export default function PlatformConsole({ user, role, hasClientWorkspace, clientWorkspaceHref, onSignOut }: PlatformConsoleProps) {
  const [tenants, setTenants] = useState<PlatformTenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<PlatformTenant | null>(null);
  const selectedTenantIdRef = useRef<string | null>(null);
  selectedTenantIdRef.current = selected?.tenant_id ?? null;
  const [billingTenantId, setBillingTenantId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TenantDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState<"overview" | "integration" | "billing" | "activity" | "profile" | "admin" | "members">("overview");
  const [profileDraft, setProfileDraft] = useState<TenantProfileDraft | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileSuccess, setProfileSuccess] = useState("");
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [tenantMembers, setTenantMembers] = useState<TenantMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState("");
  const [membersNotice, setMembersNotice] = useState("");
  const [memberActionBusy, setMemberActionBusy] = useState("");
  const [navOpen, setNavOpen] = useState(false);
  const [section, setSection] = useState<PlatformSection>("clients");
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [healthError, setHealthError] = useState("");
  const [healthLoading, setHealthLoading] = useState(false);
  const [audit, setAudit] = useState<AuditLog | null>(null);
  const [auditError, setAuditError] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditPage, setAuditPage] = useState(0);

  const { confirm, confirmElement } = useConfirm();
  const canManage = role === "owner";
  const auditPageSize = 50;
  const overviewRequestRef = useRef(0);
  const healthRequestRef = useRef(0);
  const auditRequestRef = useRef(0);
  const profileMutationRequestRef = useRef(0);
  const adminMutationRequestRef = useRef(0);
  const membersRequestRef = useRef(0);

  useEffect(() => {
    if (!detail) { setProfileDraft(null); return; }
    setProfileDraft({
      name: detail.tenant.name || "",
      companyName: detail.tenant.company_name || "",
      businessType: detail.tenant.business_type || "",
      countryCode: detail.tenant.country_code || "",
      website: detail.tenant.website || "",
      contactPhone: detail.tenant.contact_phone || "",
    });
    setProfileError("");
    setAdminError("");
    setTenantMembers([]);
    setMembersError("");
    setMembersNotice("");
  }, [detail]);

  useEffect(() => {
    // A mutation started for the previous workspace must not keep the new
    // workspace's controls busy or clear a newer mutation's busy state.
    profileMutationRequestRef.current += 1;
    adminMutationRequestRef.current += 1;
    membersRequestRef.current += 1;
    setTenantMembers([]);
    setMembersLoading(false);
    setMemberActionBusy("");
    setProfileSaving(false);
    setAdminSaving(false);
    setProfileSuccess("");
    setProfileError("");
    setAdminError("");
  }, [selected?.tenant_id]);

  const refreshTenantDetail = useCallback(async (tenantId: string) => {
    if (!supabase) throw new Error("Supabase is not configured for this deployment.");
    const { data, error: rpcError } = await withTimeout(
      supabase.rpc("platform_tenant_detail", { p_tenant_id: tenantId }),
      "Refreshing workspace detail",
    );
    if (rpcError) throw rpcError;
    const parsed = asObject<TenantDetail>(data);
    if (!parsed) throw new Error("The updated workspace details could not be loaded.");
    if (selectedTenantIdRef.current === tenantId) setDetail(parsed);
    return parsed;
  }, []);

  const saveTenantProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManage || !selected || !profileDraft || !supabase || profileSaving) return;
    const tenantId = selected.tenant_id;
    const requestId = ++profileMutationRequestRef.current;
    setProfileSaving(true);
    setProfileError("");
    setProfileSuccess("");
    try {
      const { error: saveError } = await withTimeout(supabase.rpc("platform_update_tenant_profile", {
        p_tenant_id: selected.tenant_id,
        p_name: profileDraft.name.trim(),
        p_company_name: profileDraft.companyName.trim() || null,
        p_business_type: profileDraft.businessType || null,
        p_country_code: profileDraft.countryCode.trim().toUpperCase() || null,
        p_website: profileDraft.website.trim() || null,
        p_contact_phone: profileDraft.contactPhone.trim() || null,
      }), "Saving tenant profile");
      if (saveError) throw saveError;
      // Do not start a refresh for a workspace whose editor has since closed
      // or whose selection has changed. This also avoids unnecessary stale RPCs.
      if (requestId !== profileMutationRequestRef.current || selectedTenantIdRef.current !== tenantId) return;
      const refreshed = await refreshTenantDetail(tenantId);
      if (requestId !== profileMutationRequestRef.current || selectedTenantIdRef.current !== tenantId) return;
      setSelected((current) => current?.tenant_id === tenantId ? { ...current, name: refreshed.tenant.name } : current);
      setProfileSuccess("Company profile saved.");
      void load();
    } catch (cause) {
      if (selectedTenantIdRef.current === selected.tenant_id) setProfileError(cause instanceof Error ? cause.message : "The tenant profile could not be saved.");
    } finally {
      if (requestId === profileMutationRequestRef.current && selectedTenantIdRef.current === tenantId) setProfileSaving(false);
    }
  };

  const profileChangedFields = detail && profileDraft ? [
    profileDraft.name !== (detail.tenant.name || "") ? "Workspace name" : null,
    profileDraft.companyName !== (detail.tenant.company_name || "") ? "Company name" : null,
    profileDraft.businessType !== (detail.tenant.business_type || "") ? "Business type" : null,
    profileDraft.countryCode !== (detail.tenant.country_code || "") ? "Country" : null,
    profileDraft.website !== (detail.tenant.website || "") ? "Website" : null,
    profileDraft.contactPhone !== (detail.tenant.contact_phone || "") ? "Contact phone" : null,
  ].filter((field): field is string => Boolean(field)) : [];
  const profileHasUnsavedChanges = profileChangedFields.length > 0;

  const loadTenantMembers = useCallback(async (tenantId: string) => {
    if (!supabase) { setMembersError("Supabase is not configured for this deployment."); return; }
    const requestId = ++membersRequestRef.current;
    setMembersLoading(true);
    setMembersError("");
    setMembersNotice("");
    try {
      const { data, error: invokeError } = await withTimeout(
        supabase.functions.invoke("platform-client-management", { body: { action: "list_members", tenant_id: tenantId } }),
        "Loading workspace members",
      );
      if (requestId !== membersRequestRef.current || selectedTenantIdRef.current !== tenantId) return;
      if (invokeError || data?.error || data?.ok !== true || !Array.isArray(data?.members)) {
        const status = (invokeError as { context?: { status?: number } } | null)?.context?.status;
        const message = status === 404
          ? "Member management is not deployed in the connected backend yet. No workspace data was changed."
          : data?.error ?? invokeError?.message ?? "Workspace members could not be loaded.";
        throw new Error(message);
      }
      setTenantMembers(data.members as TenantMember[]);
    } catch (cause) {
      if (requestId === membersRequestRef.current && selectedTenantIdRef.current === tenantId) {
        setMembersError(cause instanceof Error ? cause.message : "Workspace members could not be loaded.");
        setTenantMembers([]);
      }
    } finally {
      if (requestId === membersRequestRef.current) setMembersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selected || detailTab !== "members" || !canManage) return;
    void loadTenantMembers(selected.tenant_id);
  }, [selected?.tenant_id, detailTab, canManage, loadTenantMembers]);

  const manageTenantMember = async (member: TenantMember, action: "remove_member" | "request_password_reset" | "update_role", nextRole?: string) => {
    if (!canManage || !selected || !supabase || memberActionBusy) return;
    const tenantId = selected.tenant_id;
    const title = action === "remove_member" ? "Remove workspace access?"
      : action === "request_password_reset" ? "Send password-reset email?"
      : "Change workspace role?";
    const description = action === "remove_member"
      ? "This removes this person's access to this workspace only. Their MobiWave login and memberships in other workspaces will remain unchanged."
      : action === "request_password_reset"
        ? "A secure recovery link will be sent to the member's registered email. Passwords are never viewed or set by MobiWave staff. The login is shared across all workspaces."
        : `Change ${member.name}'s role from ${roleLabel(member.role)} to ${roleLabel(nextRole ?? member.role)}?`;
    const confirmed = await confirm({
      title,
      description,
      confirmLabel: action === "remove_member" ? "Remove access" : action === "request_password_reset" ? "Send reset email" : "Update role",
      cancelLabel: "Cancel",
      destructive: action === "remove_member",
    });
    if (!confirmed || selectedTenantIdRef.current !== tenantId) return;

    const busyKey = member.user_id + ":" + action;
    setMemberActionBusy(busyKey);
    setMembersError("");
    setMembersNotice("");
    try {
      const { data, error: invokeError } = await withTimeout(
        supabase.functions.invoke("platform-client-management", {
          body: { action, tenant_id: tenantId, user_id: member.user_id, ...(nextRole ? { role: nextRole } : {}) },
        }),
        "Updating workspace member",
      );
      if (invokeError || data?.error || data?.ok !== true) {
        const status = (invokeError as { context?: { status?: number } } | null)?.context?.status;
        const message = status === 404
          ? "Member management is not deployed in the connected backend yet. No workspace data was changed."
          : data?.error ?? invokeError?.message ?? "The member action could not be completed.";
        throw new Error(message);
      }
      await loadTenantMembers(tenantId);
      setMembersNotice(action === "remove_member"
        ? "Workspace access removed. The MobiWave login and other workspace memberships were retained."
        : action === "request_password_reset"
          ? "Password-reset email requested. The member will receive a secure recovery link."
          : "Workspace role updated.");
    } catch (cause) {
      if (selectedTenantIdRef.current === tenantId) setMembersError(cause instanceof Error ? cause.message : "The member action could not be completed.");
    } finally {
      if (selectedTenantIdRef.current === tenantId) setMemberActionBusy("");
    }
  };

  const confirmDiscardProfileChanges = async () => {
    if (profileSaving) {
      setProfileError("Please wait for the company profile save to finish before closing this workspace.");
      return false;
    }
    if (!profileHasUnsavedChanges) return true;
    return confirm({
      title: "Discard company profile changes?",
      description: "You have unsaved changes to this client's company profile. Discarding will leave the saved profile unchanged.",
      confirmLabel: "Discard changes",
      cancelLabel: "Continue editing",
      destructive: true,
    });
  };

  const closeTenantDetails = async () => {
    if (await confirmDiscardProfileChanges()) setSelected(null);
  };

  const updateTenantAdminFlag = async (flag: "demo" | "billing_exempt", nextValue: boolean) => {
    if (!canManage || !selected || !supabase || adminSaving) return;
    const action = flag === "demo" ? "demo designation" : "billing exemption";
    const confirmation = nextValue
      ? (flag === "demo" ? "Confirm marking this workspace as a demo account?" : "Confirm exempting this workspace from MobiWave subscription billing?")
      : "Confirm removing this workspace's " + action + "?";
    const confirmed = await confirm({
      title: flag === "demo" ? "Change demo designation?" : "Change billing exemption?",
      description: confirmation + " This change is recorded in the platform audit log and affects MobiWave subscription administration only.",
      confirmLabel: "Confirm change",
      cancelLabel: "Keep current",
    });
    if (!confirmed) return;
    const tenantId = selected.tenant_id;
    const requestId = ++adminMutationRequestRef.current;
    setAdminSaving(true);
    setAdminError("");
    try {
      const result = flag === "demo"
        ? await withTimeout(supabase.rpc("platform_set_tenant_demo", { p_tenant_id: tenantId, p_is_demo: nextValue }), "Updating demo designation")
        : await withTimeout(supabase.rpc("platform_set_billing_exemption", { p_tenant_id: tenantId, p_exempt: nextValue }), "Updating billing exemption");
      if (result.error) throw result.error;
      if (requestId !== adminMutationRequestRef.current || selectedTenantIdRef.current !== tenantId) return;
      await refreshTenantDetail(tenantId);
      if (requestId === adminMutationRequestRef.current && selectedTenantIdRef.current === tenantId) void load();
    } catch (cause) {
      if (selectedTenantIdRef.current === tenantId) setAdminError(cause instanceof Error ? cause.message : "The " + action + " could not be updated.");
    } finally {
      if (requestId === adminMutationRequestRef.current && selectedTenantIdRef.current === tenantId) setAdminSaving(false);
    }
  };

  const load = useCallback(async () => {
    if (!supabase) {
      setError("Supabase is not configured for this deployment.");
      setLoading(false);
      return;
    }
    const requestId = ++overviewRequestRef.current;
    setLoading(true);
    setError("");
    try {
      const { data, error: rpcError } = await withTimeout(supabase.rpc("platform_tenant_overview"), "Loading client workspaces");
      if (requestId !== overviewRequestRef.current) return;
      if (rpcError) {
        setError(rpcError.message);
        return;
      }
      setTenants(Array.isArray(data) ? data as PlatformTenant[] : []);
    } catch (cause) {
      if (requestId === overviewRequestRef.current) setError(cause instanceof Error ? cause.message : "The platform overview request failed.");
    } finally {
      if (requestId === overviewRequestRef.current) setLoading(false);
    }
  }, []);

  const loadHealth = useCallback(async () => {
    if (!supabase) { setHealthError("Supabase is not configured for this deployment."); return; }
    const requestId = ++healthRequestRef.current;
    setHealthLoading(true);
    setHealthError("");
    try {
      const { data, error: rpcError } = await withTimeout(supabase.rpc("platform_system_health"), "Loading service health");
      if (requestId !== healthRequestRef.current) return;
      if (rpcError) { setHealthError(rpcError.message); setHealth(null); return; }
      const parsed = asObject<SystemHealth>(data);
      if (!parsed) { setHealthError("Service health returned an unexpected response."); setHealth(null); return; }
      setHealth(parsed);
    } catch (cause) {
      if (requestId === healthRequestRef.current) { setHealthError(cause instanceof Error ? cause.message : "The service health request failed."); setHealth(null); }
    } finally {
      if (requestId === healthRequestRef.current) setHealthLoading(false);
    }
  }, []);

  const loadAudit = useCallback(async (page: number) => {
    if (!supabase) { setAuditError("Supabase is not configured for this deployment."); return; }
    const requestId = ++auditRequestRef.current;
    setAuditLoading(true);
    setAuditError("");
    try {
      const { data, error: rpcError } = await withTimeout(
        supabase.rpc("platform_billing_audit_log", { p_limit: auditPageSize, p_offset: page * auditPageSize }),
        "Loading the audit log",
      );
      if (requestId !== auditRequestRef.current) return;
      if (rpcError) { setAuditError(rpcError.message); setAudit(null); return; }
      const parsed = asObject<AuditLog>(data);
      if (!parsed) { setAuditError("The audit log returned an unexpected response."); setAudit(null); return; }
      setAudit(parsed);
    } catch (cause) {
      if (requestId === auditRequestRef.current) { setAuditError(cause instanceof Error ? cause.message : "The audit log request failed."); setAudit(null); }
    } finally {
      if (requestId === auditRequestRef.current) setAuditLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (section === "health") void loadHealth();
    if (section === "audit") void loadAudit(auditPage);
  }, [section, auditPage, loadHealth, loadAudit]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    if (!supabase) {
      setDetailError("Supabase is not configured for this deployment.");
      setDetailLoading(false);
      return;
    }
    withTimeout(supabase.rpc("platform_tenant_detail", { p_tenant_id: selected.tenant_id }), "Loading workspace detail")
      .then(({ data, error: rpcError }: { data?: any; error?: any }) => {
        if (!active) return;
        if (rpcError) { setDetailError(rpcError.message); return; }
        const parsed = asObject<TenantDetail>(data);
        if (!parsed) { setDetailError("Operational detail is unavailable for this workspace."); return; }
        setDetail(parsed);
      })
      .catch((cause: unknown) => {
        if (active) setDetailError(cause instanceof Error ? cause.message : "The workspace detail request failed.");
      })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selected]);



  useEffect(() => {
    if (!navOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNavOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [navOpen]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return tenants;
    return tenants.filter((tenant) =>
      `${tenant.name} ${tenant.slug} ${tenant.display_phone_number ?? ""}`.toLowerCase().includes(term),
    );
  }, [search, tenants]);

  const connected = tenants.filter((tenant) => tenant.whatsapp_connected).length;
  const openConversations = tenants.reduce((total, tenant) => total + count(tenant.open_conversation_count), 0);
  const messages30d = tenants.reduce((total, tenant) => total + count(tenant.message_count_30d), 0);
  const healthPercent = tenants.length ? Math.round((connected / tenants.length) * 100) : 0;

  const selectedConnection = selected ? connectionLabel(selected) : "";
  const detailStats = selected ? [
    ["Team members", formatCount(detail?.counts.members ?? selected.member_count)],
    ["Contacts", formatCount(detail?.counts.contacts ?? selected.contact_count)],
    ["Open chats", formatCount(detail?.counts.open_conversations ?? selected.open_conversation_count)],
    ["Campaigns", formatCount(detail?.counts.campaigns ?? selected.campaign_count)],
    ["Approved templates", formatCount(detail?.counts.approved_templates ?? selected.approved_template_count)],
    ["Messages · 30 days", formatCount(detail?.counts.messages_30d ?? selected.message_count_30d)],
  ] : [];

  const sectionTitle = section === "billing" ? "Billing & accounts" : section === "health" ? "Service health" : section === "audit" ? "Audit log" : "Client workspaces";

  function openSection(next: PlatformSection) {
    setSection(next);
    setNavOpen(false);
    if (next === "audit") setAuditPage(0);
  }

  return (
    <div className="platform-shell">
      {navOpen && (
        <button
          type="button"
          className="platform-backdrop"
          aria-label="Close platform navigation"
          onClick={() => setNavOpen(false)}
        />
      )}

      <aside className={"platform-sidebar " + (navOpen ? "is-open" : "")} aria-label="Platform navigation">
        <div className="platform-sidebar-head">
          <div className="platform-brand-row">
            <Brand />
            <span className="platform-badge">Platform</span>
            <button type="button" className="icon-btn platform-nav-close" aria-label="Close platform navigation" onClick={() => setNavOpen(false)}>
              <X size={17} />
            </button>
          </div>
          <p className="platform-sidebar-caption">Service operator console</p>
        </div>

        <div className="platform-operator">
          <div className="platform-operator-row">
            <div className="platform-operator-avatar">{user.email?.slice(0, 1).toUpperCase() ?? "P"}</div>
            <div className="platform-operator-copy">
              <strong>{user.email ?? "Platform owner"}</strong>
              <span>{roleLabel(role)} access</span>
            </div>
          </div>
          <div className="platform-operator-meta"><ShieldCheck size={13} /> Separate from client workspace roles</div>
        </div>

        <nav className="platform-nav" aria-label="Platform sections">
          <div className="platform-nav-label">Platform</div>
          <button type="button" className={"platform-nav-item " + (section === "clients" ? "active" : "")} aria-current={section === "clients" ? "page" : undefined} onClick={() => openSection("clients")}>
            <Building2 size={18} />
            <span>Client workspaces</span>
          </button>
          <button type="button" className={"platform-nav-item " + (section === "health" ? "active" : "")} aria-current={section === "health" ? "page" : undefined} onClick={() => openSection("health")}>
            <Activity size={18} />
            <span>Service health</span>
          </button>
          <button type="button" className={"platform-nav-item " + (section === "billing" ? "active" : "")} aria-current={section === "billing" ? "page" : undefined} disabled={!canManage} title={canManage ? "Manage billing and client accounts" : "Billing is restricted to platform owners"} onClick={() => openSection("billing")}>
            <CircleDollarSign size={18} />
            <span>Billing &amp; accounts</span>
          </button>
          <button type="button" className={"platform-nav-item " + (section === "audit" ? "active" : "")} aria-current={section === "audit" ? "page" : undefined} disabled={!canManage} title={canManage ? "Every billing and settlement change" : "The audit log is restricted to platform owners"} onClick={() => openSection("audit")}>
            <History size={18} />
            <span>Audit log</span>
          </button>
          <div className="platform-nav-label">Account</div>
          {hasClientWorkspace && (
            <a className="platform-nav-item" href={clientWorkspaceHref ?? "/dashboard"} onClick={() => setNavOpen(false)}>
              <ArrowLeft size={18} />
              <span>Client workspace</span>
            </a>
          )}
          <button type="button" className="platform-nav-item" onClick={onSignOut}>
            <LogOut size={18} />
            <span>Sign out</span>
          </button>
        </nav>

        <div className="platform-sidebar-foot">
          <div className="platform-security-note">
            <ShieldCheck size={16} />
            <p>
              <strong>Aggregate view by default</strong>
              <span>Message content and Meta credentials stay inside each client workspace.</span>
            </p>
          </div>
        </div>
      </aside>

      <main className="platform-main">
        <header className="platform-topbar">
          <button
            type="button"
            className="icon-btn platform-menu-button"
            aria-label="Open platform navigation"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(true)}
          >
            <Menu size={19} />
          </button>
          <div className="platform-breadcrumbs">
            <span>MobiWave Platform</span>
            <span className="crumb-sep">/</span>
            <strong>{sectionTitle}</strong>
          </div>
          <div className="platform-top-actions">
            <span className="platform-pill"><ShieldCheck size={13} /> {roleLabel(role)}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Refresh platform data"
              onClick={() => {
                if (section === "health") void loadHealth();
                else if (section === "audit") void loadAudit(auditPage);
                else void load();
              }}
            >
              <RefreshCw size={17} className={loading || healthLoading || auditLoading ? "spin" : ""} />
            </button>
            <div className="mini-avatar" aria-hidden="true">{user.email?.slice(0, 1).toUpperCase() ?? "P"}</div>
          </div>
        </header>

        <section className="platform-content">
          {section === "billing" ? <PlatformBilling initialCustomerId={billingTenantId} onInitialCustomerHandled={() => setBillingTenantId(null)} /> : section === "health" ? (
            <>
              <div className="platform-heading">
                <div>
                  <div className="eyebrow"><Activity size={12} /> PLATFORM OPERATIONS</div>
                  <h1>Service health</h1>
                  <p>Worker schedules, delivery queues and settlement backlogs across every client workspace.</p>
                </div>
                <div className="platform-heading-actions">
                  <button type="button" className="btn btn-primary" onClick={() => void loadHealth()} disabled={healthLoading}>
                    <RefreshCw size={15} className={healthLoading ? "spin" : ""} /> Refresh
                  </button>
                </div>
              </div>

              {healthError && <div className="inline-notice" role="alert">Could not load service health: {healthError}</div>}

              {healthLoading && !health ? (
                <div className="panel billing-loading"><LoaderCircle size={20} className="spin" /> Loading service health…</div>
              ) : health ? (
                <>
                  <div className="platform-kpi-grid">
                    <KpiCard label="Meta events pending" value={formatCount(health.queues.meta_events_pending)} icon={<MessageCircle size={16} />} hint={`${formatCount(health.queues.meta_events_dead)} dead-lettered`} tone={health.queues.meta_events_dead > 0 ? "danger" : "brand"} />
                    <KpiCard label="Webhook deliveries" value={formatCount(health.queues.webhook_queued + health.queues.webhook_failed)} icon={<Zap size={16} />} hint={`${formatCount(health.queues.webhook_failed)} failed · ${formatCount(health.queues.webhook_dead)} dead`} tone={health.queues.webhook_dead > 0 ? "danger" : "success"} />
                    <KpiCard label="Stuck sends" value={formatCount(health.queues.send_attempts_stuck)} icon={<ShieldAlert size={16} />} hint={`${formatCount(health.queues.messages_outcome_unknown_7d)} outcome unknown · 7d`} tone={health.queues.send_attempts_stuck > 0 ? "warning" : "success"} />
                    <KpiCard label="Unplanned workspaces" value={formatCount(health.billing.tenants_without_plan)} icon={<CreditCard size={16} />} hint={`${formatCount(health.billing.tenants_disconnected)} not connected to Meta`} tone={health.billing.tenants_without_plan > 0 ? "warning" : "success"} />
                  </div>

                  <div className="platform-attention">
                    {[
                      { label: "Overdue invoices", value: health.billing.overdue_invoices, hint: "Past the due date", tone: health.billing.overdue_invoices > 0 ? "is-danger" : "is-ok", icon: <Receipt size={16} /> },
                      { label: "Dead-lettered events", value: health.queues.meta_events_dead, hint: "Exhausted retries", tone: health.queues.meta_events_dead > 0 ? "is-danger" : "is-ok", icon: <MessageCircle size={16} /> },
                      { label: "Stuck sends", value: health.queues.send_attempts_stuck, hint: "No update in 10 min", tone: health.queues.send_attempts_stuck > 0 ? "is-warning" : "is-ok", icon: <ShieldAlert size={16} /> },
                      { label: "Dunning failures", value: health.dunning.failed_7d, hint: "Failed in the last 7 days", tone: health.dunning.failed_7d > 0 ? "is-warning" : "is-ok", icon: <History size={16} /> },
                    ].map((item) => (
                      <div className={"platform-attention-item " + item.tone} key={item.label}>
                        <span className="platform-attention-icon">{item.icon}</span>
                        <div>
                          <strong>{formatCount(item.value)}</strong>
                          <span>{item.label} · {item.hint}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="platform-footnote">
                    <Activity size={14} />
                    Snapshot generated {formatDateTime(health.generated_at)}. Queues are polled every minute by the scheduled workers.
                  </p>

                  <div className="platform-toolbar">
                    <div><h2>Worker schedules</h2><p>pg_cron jobs and their most recent run</p></div>
                  </div>
                  <div className="source-list platform-table-wrap">
                    <div className="platform-table platform-health-table">
                      <div className="platform-table-head platform-health-grid">
                        <span>JOB</span><span>STATE</span><span>LAST RUN</span><span>RESULT</span><span>MESSAGE</span>
                      </div>
                      {health.cron_jobs.length === 0 ? (
                        <Empty icon={<Database size={24} />} title="No scheduled jobs" text="Worker schedules will appear once pg_cron jobs are registered." />
                      ) : health.cron_jobs.map((job) => (
                        <div className="platform-table-row platform-health-grid platform-row-static" key={job.jobname}>
                          <span className="platform-job-cell">
                            <strong>{job.jobname}</strong>
                            <code>{job.schedule}</code>
                          </span>
                          <span data-label="State"><Pill tone={job.active ? "success" : "neutral"} label={job.active ? "active" : "paused"} /></span>
                          <span className="platform-table-time" data-label="Last run">{job.last_start ? relativeTime(job.last_start) : "Never run"}</span>
                          <span data-label="Result"><Pill tone={jobTone(job.last_status)} label={job.last_status ?? "never run"} /></span>
                          <span className="platform-table-time platform-health-message" data-label="Message">{job.last_message || "—"}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="platform-toolbar">
                    <div><h2>Settlement and dunning</h2><p>Billing state that needs an operator decision</p></div>
                  </div>
                  <div className="dead-letter-grid">
                    {[
                      ["Open invoices", health.billing.open_invoices, "Issued and unpaid"],
                      ["Overdue invoices", health.billing.overdue_invoices, "Past the due date"],
                      ["Dunning pending", health.dunning.pending, "Reminders not yet sent"],
                      ["Dunning failures", health.dunning.failed_7d, "Failed in the last 7 days"],
                      ["Oldest webhook", health.queues.oldest_webhook_at ? relativeTime(health.queues.oldest_webhook_at) : "None", "Oldest undelivered queue item"],
                      ["Dead-lettered events", health.queues.meta_events_dead, "Meta events that exhausted retries"],
                    ].map(([label, value, hint]) => (
                      <div className="panel platform-detail-stat" key={String(label)}>
                        <span>{label}</span>
                        <strong>{typeof value === "number" ? formatCount(value) : value}</strong>
                        <small className="platform-stat-hint">{hint}</small>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </>
          ) : section === "audit" ? (
            <>
              <div className="platform-heading">
                <div>
                  <div className="eyebrow"><History size={12} /> REVENUE OPERATIONS</div>
                  <h1>Audit log</h1>
                  <p>Append-only record of every tier, invoice, payment and settlement change.</p>
                </div>
                <div className="platform-heading-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => void loadAudit(auditPage)} disabled={auditLoading}>
                    <RefreshCw size={14} className={auditLoading ? "spin" : ""} /> Refresh
                  </button>
                </div>
              </div>

              {auditError && <div className="inline-notice" role="alert">Could not load the audit log: {auditError}</div>}

              {auditLoading && !audit ? (
                <div className="panel billing-loading"><LoaderCircle size={20} className="spin" /> Loading audit entries…</div>
              ) : audit && audit.entries.length > 0 ? (
                <>
                  <div className="panel audit-list">
                    {audit.entries.map((entry) => (
                      <article className="audit-entry" key={entry.id}>
                        <div className="audit-icon"><History size={14} /></div>
                        <div className="audit-copy">
                          <div className="audit-heading">
                            <strong>{entry.action.replaceAll("_", " ")}</strong>
                            <time>{formatDateTime(entry.created_at)}</time>
                          </div>
                          <p>
                            {entry.entity_type} · <code>{entry.entity_id}</code>
                            {entry.actor_email ? <> · by {entry.actor_email}</> : <> · by system</>}
                          </p>
                          {Object.keys(entry.details ?? {}).length > 0 && (
                            <div className="audit-details">
                              {Object.entries(entry.details).map(([key, value]) => (
                                <span key={key}>
                                  <em>{key.replaceAll("_", " ")}</em>
                                  <b>{typeof value === "object" ? JSON.stringify(value) : String(value)}</b>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                  <div className="pagination-controls">
                    <button className="secondary-button compact" disabled={auditPage === 0} onClick={() => setAuditPage((page) => Math.max(0, page - 1))}>Previous</button>
                    <span>Page {auditPage + 1} · {formatCount(audit.total)} entries</span>
                    <button className="secondary-button compact" disabled={(auditPage + 1) * auditPageSize >= audit.total} onClick={() => setAuditPage((page) => page + 1)}>Next</button>
                  </div>
                </>
              ) : (
                <div className="panel">
                  <Empty icon={<History size={24} />} title="No audit entries yet" text="Billing, invoice, payment and settlement changes will be recorded here." />
                </div>
              )}
            </>
          ) : (
          <>
          <div className="platform-heading">
            <div>
              <div className="eyebrow"><Activity size={12} /> PLATFORM OPERATIONS</div>
              <h1>Client workspaces</h1>
              <p>Cross-tenant service overview. Client message content and credentials stay inside each workspace.</p>
            </div>
            <div className="platform-heading-actions">
              {hasClientWorkspace && (
                <a className="btn btn-secondary" href={clientWorkspaceHref ?? "/dashboard"}>
                  <ArrowLeft size={14} /> Client workspace
                </a>
              )}
              <button type="button" className="btn btn-primary" onClick={() => void load()} disabled={loading}>
                <RefreshCw size={15} className={loading ? "spin" : ""} /> Refresh
              </button>
            </div>
          </div>

          {error && <div className="inline-notice" role="alert">Could not load the platform overview: {error}</div>}

          <div className="platform-kpi-grid">
            <KpiCard label="Client workspaces" value={formatCount(tenants.length)} icon={<Building2 size={16} />} hint="Tenant-scoped accounts" />
            <KpiCard label="Connected to Meta" value={formatCount(connected)} icon={<ShieldCheck size={16} />} hint={`${Math.max(0, tenants.length - connected)} awaiting connection`} />
            <KpiCard label="Open conversations" value={formatCount(openConversations)} icon={<MessageCircle size={16} />} hint="Across all client workspaces" />
            <KpiCard label="Messages · 30 days" value={formatCount(messages30d)} icon={<Zap size={16} />} hint="Inbound and outbound" />
          </div>

          <div className="platform-split">
            <section className="panel platform-workspaces">
              <div className="platform-toolbar platform-workspaces-head">
                <div>
                  <h2>Workspaces</h2>
                  <p>{filtered.length} of {tenants.length} client workspace(s)</p>
                </div>
                <div className="search-field platform-search">
                  <Search size={16} />
                  <input
                    aria-label="Search client workspaces"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search name, slug or number…"
                  />
                </div>
              </div>

              <div className="platform-table-wrap">
                <div className="platform-table platform-workspace-table">
                  <div className="platform-table-head">
                    <span>WORKSPACE</span>
                    <span>TEAM</span>
                    <span>CONTACTS</span>
                    <span>OPEN CHATS</span>
                    <span>WHATSAPP</span>
                    <span>LAST ACTIVITY</span>
                  </div>
                  {loading ? (
                    <Empty icon={<LoaderCircle size={22} className="spin" />} title="Loading client workspaces" text="Aggregate platform metrics will appear here." />
                  ) : filtered.length === 0 ? (
                    <Empty
                      icon={<Building2 size={24} />}
                      title={search.trim() ? "No matching workspaces" : "No client workspaces yet"}
                      text={search.trim() ? "Try a different name, slug or phone number." : "Client workspaces will appear here after they are created."}
                    />
                  ) : filtered.map((tenant) => (
                    <button
                      type="button"
                      className="platform-table-row"
                      key={tenant.tenant_id}
                      aria-label={`Open workspace ${tenant.name}`}
                      onClick={() => { setDetail(null); setDetailError(""); setDetailLoading(true); setDetailTab("overview"); setSelected(tenant); }}
                    >
                      <span className="platform-workspace-cell">
                        <span className="platform-workspace-avatar">{tenant.name.slice(0, 2).toUpperCase()}</span>
                        <span className="platform-workspace-copy">
                          <strong>{tenant.name}</strong>
                          <small>{tenant.slug}{tenant.display_phone_number ? ` · ${tenant.display_phone_number}` : ""}</small>
                        </span>
                      </span>
                      <span className="platform-table-number" data-label="Team">{formatCount(tenant.member_count)}</span>
                      <span className="platform-table-number" data-label="Contacts">{formatCount(tenant.contact_count)}</span>
                      <span className="platform-table-number" data-label="Open chats">{formatCount(tenant.open_conversation_count)}</span>
                      <span data-label="WhatsApp">
                        <span className={"platform-connection " + (tenant.whatsapp_connected ? "is-connected" : "is-disconnected")}>
                          <span className="platform-connection-dot" /> {connectionLabel(tenant)}
                        </span>
                      </span>
                      <span className="platform-table-time" data-label="Last activity">{relativeTime(tenant.last_message_at)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <div className="platform-target">
              <div className="platform-target-head">
                <strong>Connection health</strong>
                <span className="platform-target-badge">Live</span>
              </div>
              <p className="platform-target-sub">
                {tenants.length
                  ? `${connected} of ${tenants.length} client workspaces have a verified, enabled WhatsApp connection.`
                  : "No client workspaces have been created yet."}
              </p>
              <div className="platform-target-gauge">
                <svg viewBox="0 0 120 68" aria-hidden="true">
                  <path d="M12 60a48 48 0 0 1 96 0" fill="none" stroke="rgba(255,255,255,.28)" strokeWidth="8" strokeLinecap="round" />
                  <path
                    d="M12 60a48 48 0 0 1 96 0"
                    fill="none" stroke="var(--color-surface)" strokeWidth="8" strokeLinecap="round"
                    strokeDasharray={`${(healthPercent / 100) * 151} 151`}
                  />
                </svg>
                <div className="platform-target-gauge-label">
                  <strong>{healthPercent}%</strong>
                  <span>{connected} connected</span>
                </div>
              </div>
              <p className="platform-target-note">
                {tenants.length
                  ? `${plural(Math.max(0, tenants.length - connected), "workspace")} ${tenants.length - connected === 1 ? "still needs" : "still need"} a verified Meta connection before campaigns can send.`
                  : "Create a client workspace to start the platform connection overview."}
              </p>
              <div className="platform-target-stats">
                <div><strong>{formatCount(connected)}</strong><span>Connected</span></div>
                <div><strong>{formatCount(Math.max(0, tenants.length - connected))}</strong><span>Pending</span></div>
                <div><strong>{formatCount(tenants.length)}</strong><span>Total</span></div>
              </div>
            </div>
          </div>

          <p className="platform-footnote">
            <ShieldCheck size={14} />
            Client message content and provider credentials stay workspace-scoped. Opening a client workspace requires explicit membership.
          </p>
          </>)}
        </section>

        <footer className="footer platform-footer">
          <span>© 2026 MobiWave Innovations Ltd</span>
          <span><span className={connected === tenants.length && tenants.length > 0 ? "footer-dot is-connected" : "footer-dot"} /> Platform operations</span>
        </footer>
      </main>

      <Modal open={Boolean(selected)} onClose={() => void closeTenantDetails()} labelledBy="platform-detail-title" className="platform-detail">
        {selected && <>
            <div className="modal-head">
              <div className="modal-head-copy">
                <div className="eyebrow"><Building2 size={12} /> CLIENT WORKSPACE</div>
                <h2 id="platform-detail-title">{selected.name}</h2>
                <p>{selected.slug} · Created {formatDate(selected.created_at)}</p>
              </div>
              <div className="modal-head-actions">
                <button type="button" className="icon-btn" aria-label="Close workspace details" disabled={profileSaving} onClick={() => void closeTenantDetails()}>
                  <X size={17} />
                </button>
              </div>
            </div>

            <div className="platform-detail-connection">
              <span className={"platform-connection " + (selected.whatsapp_connected ? "is-connected" : "is-disconnected")}>
                <span className="platform-connection-dot" /> {selectedConnection}
              </span>
              <span>{selected.display_phone_number ?? "No WhatsApp number connected"}</span>
            </div>

            <div className="platform-detail-grid">
              {detailStats.map(([label, value]) => (
                <div className="platform-detail-stat" key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>

            <div className="billing-tabs platform-detail-tabs" role="tablist" aria-label="Workspace detail sections">
              {([
                ["overview", "Overview"],
                ["integration", "Integrations"],
                ...(canManage ? [["profile", "Company profile"] as const, ["members", "Members"] as const, ["billing", "Billing"] as const, ["admin", "Administration"] as const] : []),
                ["activity", "Activity"],
              ] as const).map(([tab, label]) => (
                <button
                  type="button"
                  key={tab}
                  id={`platform-detail-tab-${tab}`}
                  role="tab"
                  aria-selected={detailTab === tab}
                  aria-controls="platform-detail-panel"
                  tabIndex={detailTab === tab ? 0 : -1}
                  className={detailTab === tab ? "is-active" : ""}
                  onKeyDown={(event) => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const tabs = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
                    const currentIndex = tabs.indexOf(event.currentTarget);
                    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                    const nextTab = tabs[nextIndex];
                    const nextTabId = nextTab?.id.replace("platform-detail-tab-", "") as typeof tab | undefined;
                    if (nextTabId) setDetailTab(nextTabId);
                    nextTab?.focus();
                  }}
                  onClick={() => setDetailTab(tab)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div role="tabpanel" id="platform-detail-panel" aria-labelledby={`platform-detail-tab-${detailTab}`} tabIndex={0}>
            {detailLoading ? (
              <p className="platform-detail-loading"><LoaderCircle size={15} className="spin" /> Loading operational detail…</p>
            ) : detailError ? (
              <div className="inline-notice" role="alert">Operational detail is unavailable: {detailError}</div>
            ) : detail ? (
              <>
                {detailTab === "overview" && (
                  <section className="platform-detail-section">
                    <h3>Workspace overview</h3>
                    <div className="platform-detail-kv"><span>Workspace</span><strong>{detail.tenant.name}</strong></div>
                    <div className="platform-detail-kv"><span>Workspace slug</span><strong>{detail.tenant.slug}</strong></div>
                    <div className="platform-detail-kv"><span>Created</span><strong>{formatDate(detail.tenant.created_at)}</strong></div>
                    <div className="platform-detail-kv"><span>Company</span><strong>{detail.tenant.company_name || "Not recorded"}</strong></div>
                    <div className="platform-detail-kv"><span>Business type / country</span><strong>{detail.tenant.business_type || "Not set"} · {detail.tenant.country_code || "Not set"}</strong></div>
                    <div className="platform-detail-kv"><span>Last message activity</span><strong>{relativeTime(detail.counts.last_message_at)}</strong></div>
                    <div className="platform-detail-kv"><span>WhatsApp status</span><strong>{detail.integration.connected ? "Connected and verified" : detail.integration.verified ? "Verified, disabled" : "Not connected"}</strong></div>
                  </section>
                )}
                {detailTab === "profile" && canManage && profileDraft && (
                  <form className="platform-detail-section platform-profile-form" onSubmit={saveTenantProfile}>
                    <h3>Company profile</h3>
                    <p className="platform-detail-help">Update the workspace and company contact details. The workspace URL slug is intentionally immutable to protect existing links.</p>
                    <p className="platform-profile-change-summary" role="status">
                      {profileHasUnsavedChanges ? `Unsaved changes: ${profileChangedFields.join(", ")}` : "No unsaved changes."}
                    </p>
                    <label className="platform-profile-field">Workspace name
                      <input required minLength={1} maxLength={160} value={profileDraft.name} onChange={(event) => setProfileDraft((current) => current ? { ...current, name: event.target.value } : current)} />
                    </label>
                    <label className="platform-profile-field">Legal / company name
                      <input maxLength={160} value={profileDraft.companyName} onChange={(event) => setProfileDraft((current) => current ? { ...current, companyName: event.target.value } : current)} />
                    </label>
                    <div className="platform-profile-grid">
                      <label className="platform-profile-field">Business type
                        <select value={profileDraft.businessType} onChange={(event) => setProfileDraft((current) => current ? { ...current, businessType: event.target.value } : current)}>
                          <option value="">Not specified</option>
                          <option value="business">Business</option>
                          <option value="nonprofit">Non-profit</option>
                          <option value="government">Government</option>
                          <option value="education">Education</option>
                          <option value="other">Other</option>
                        </select>
                      </label>
                      <label className="platform-profile-field">Country code
                        <input maxLength={2} pattern="[A-Za-z]{2}" placeholder="KE" value={profileDraft.countryCode} onChange={(event) => setProfileDraft((current) => current ? { ...current, countryCode: event.target.value.toUpperCase() } : current)} />
                      </label>
                    </div>
                    <label className="platform-profile-field">Website
                      <input type="url" maxLength={2048} placeholder="https://" value={profileDraft.website} onChange={(event) => setProfileDraft((current) => current ? { ...current, website: event.target.value } : current)} />
                    </label>
                    <label className="platform-profile-field">Business contact phone
                      <input type="tel" maxLength={32} value={profileDraft.contactPhone} onChange={(event) => setProfileDraft((current) => current ? { ...current, contactPhone: event.target.value } : current)} />
                    </label>
                    {profileError && <div className="inline-notice" role="alert">{profileError}</div>}
                    {profileSuccess && <div className="notice success" role="status">{profileSuccess}</div>}
                    <div className="platform-profile-actions">
                      <button type="submit" className="btn btn-primary" disabled={profileSaving || !profileHasUnsavedChanges}>
                        {profileSaving ? "Saving…" : "Save company profile"}
                      </button>
                    </div>
                  </form>
                )}
                {detailTab === "members" && canManage && (
                  <section className="platform-detail-section platform-members-section">
                    <div className="platform-members-heading">
                      <div>
                        <h3>Workspace members</h3>
                        <p className="platform-detail-help">Manage access to this client workspace. Removing a member does not delete their MobiWave login or other workspace memberships.</p>
                      </div>
                      <button type="button" className="btn btn-secondary" onClick={() => void loadTenantMembers(selected.tenant_id)} disabled={membersLoading || Boolean(memberActionBusy)}>
                        <RefreshCw size={14} className={membersLoading ? "spin" : ""} /> Refresh
                      </button>
                    </div>
                    <p className="platform-members-security-note"><ShieldCheck size={14} /> Password resets send a secure recovery email. MobiWave staff never view or set a member's password.</p>
                    {membersError && <div className="inline-notice" role="alert">{membersError}</div>}
                    {membersNotice && <div className="notice success" role="status">{membersNotice}</div>}
                    {membersLoading ? (
                      <p className="platform-detail-loading"><LoaderCircle size={15} className="spin" /> Loading workspace members…</p>
                    ) : tenantMembers.length === 0 ? (
                      <p className="platform-detail-empty">No workspace members were returned.</p>
                    ) : tenantMembers.map((member) => (
                      <div className="platform-member-row" key={member.user_id}>
                        <div className="platform-member-identity">
                          <strong>{member.name || "Workspace member"}</strong>
                          <span>{member.email || "No email identity"}</span>
                          <small>{member.pending ? "Invitation pending" : "Joined " + formatDate(member.created_at)} · Last sign-in {formatDateTime(member.last_sign_in_at)}</small>
                        </div>
                        <div className="platform-member-controls">
                          <select
                            aria-label={"Role for " + (member.name || member.email)}
                            value={member.role}
                            disabled={Boolean(memberActionBusy) || member.role === "owner"}
                            onChange={(event) => void manageTenantMember(member, "update_role", event.target.value)}
                          >
                            {member.role === "owner" && <option value="owner">Owner</option>}
                            <option value="admin">Admin</option>
                            <option value="agent">Agent</option>
                            <option value="viewer">Viewer</option>
                          </select>
                          <button type="button" className="btn btn-secondary" onClick={() => void manageTenantMember(member, "request_password_reset")} disabled={Boolean(memberActionBusy) || !member.email}>
                            Send reset link
                          </button>
                          <button type="button" className="btn btn-secondary" onClick={() => void manageTenantMember(member, "remove_member")} disabled={Boolean(memberActionBusy) || member.role === "owner"}>
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </section>
                )}
                {detailTab === "admin" && canManage && (
                  <section className="platform-detail-section">
                    <h3>Administrative controls</h3>
                    <p className="platform-detail-help">These are MobiWave account designations. They do not change Meta billing, WhatsApp message balances, or the customer's WABA payment arrangements.</p>
                    <div className="platform-admin-control">
                      <div>
                        <strong>Billing exemption</strong>
                        <p>{detail.admin?.billing_exempt ? "MobiWave subscription invoices are exempt for this workspace." : "Normal MobiWave subscription billing applies."}</p>
                      </div>
                      <button type="button" className="btn btn-secondary" disabled={adminSaving} onClick={() => void updateTenantAdminFlag("billing_exempt", !detail.admin?.billing_exempt)}>
                        {detail.admin?.billing_exempt ? "Remove exemption" : "Grant exemption"}
                      </button>
                    </div>
                    <div className="platform-admin-control">
                      <div>
                        <strong>Demo account</strong>
                        <p>{detail.admin?.is_demo ? "This workspace is designated as a demo account." : "This is not designated as a demo account."}</p>
                      </div>
                      <button type="button" className="btn btn-secondary" disabled={adminSaving} onClick={() => void updateTenantAdminFlag("demo", !detail.admin?.is_demo)}>
                        {detail.admin?.is_demo ? "Remove demo designation" : "Mark as demo"}
                      </button>
                    </div>
                    {adminError && <div className="inline-notice" role="alert">{adminError}</div>}
                    <div className="platform-detail-kv">
                      <span>Subscription lifecycle</span>
                      <strong>{detail.plan?.status || "No subscription assigned"}</strong>
                    </div>
                    <p className="platform-detail-help">Subscription suspension remains separate from these account designations. No account-wide security lock is applied by these controls.</p>
                  </section>
                )}
                {detailTab === "integration" && (
                <section className="platform-detail-section">
                  <h3>Integration and delivery</h3>
                  <div className="platform-detail-kv">
                    <span>WhatsApp integration</span>
                    <strong>{detail.integration.connected ? "Enabled and verified" : detail.integration.verified ? "Verified, not enabled" : "Not connected"}</strong>
                  </div>
                  <div className="platform-detail-kv">
                    <span>Verified name</span>
                    <strong>{detail.integration.verified_name || "Not recorded"}</strong>
                  </div>
                  <div className="platform-detail-kv">
                    <span>Last health check</span>
                    <strong>{relativeTime(detail.integration.last_health_check_at)}</strong>
                  </div>
                  <div className="platform-detail-kv">
                    <span>Quality rating / limit tier</span>
                    <strong>{detail.integration.quality_rating || "Unknown"} · {detail.integration.messaging_limit_tier || "Unknown"}</strong>
                  </div>
                  {detail.integration.last_error_code && (
                    <div className="platform-detail-kv is-warning">
                      <span>Last integration error</span>
                      <strong>{detail.integration.last_error_code}</strong>
                    </div>
                  )}
                  <div className="platform-detail-kv">
                    <span>Customer webhook queue</span>
                    <strong>{formatCount(detail.delivery_health.queued)} queued · {formatCount(detail.delivery_health.failed)} failed · {formatCount(detail.delivery_health.dead)} dead</strong>
                  </div>
                  <div className="platform-detail-kv">
                    <span>Meta events pending</span>
                    <strong>{formatCount(detail.meta_events.pending)} pending · {formatCount(detail.meta_events.dead_letter)} dead-lettered</strong>
                  </div>
                  <div className="platform-detail-kv">
                    <span>Outcome-unknown messages · 30d</span>
                    <strong>{formatCount(detail.counts.outcome_unknown_30d)}</strong>
                  </div>
                </section>
                )}

                {detailTab === "billing" && detail.plan && (
                  <section className="platform-detail-section">
                    <h3>Plan and billing</h3>
                    <div className="platform-detail-kv">
                      <span>Plan</span>
                      <strong>{detail.plan.tier_name ? `${detail.plan.tier_name}${detail.plan.status ? ` · ${detail.plan.status}` : ""}` : "No plan assigned"}</strong>
                    </div>
                    {detail.plan.tier_name && (
                      <>
                        <div className="platform-detail-kv">
                          <span>Agreed amount</span>
                          <strong>{detail.plan.monthly_price_minor === null ? "—" : `${formatMoney(detail.plan.monthly_price_minor, detail.plan.currency ?? "KES")}/mo`}</strong>
                        </div>
                        <div className="platform-detail-kv">
                          <span>Agreement dates</span>
                          <strong>{detail.plan.starts_on ? formatDate(detail.plan.starts_on) : "Not recorded"}{detail.plan.ends_on ? ` → ${formatDate(detail.plan.ends_on)}` : ""}</strong>
                        </div>
                      </>
                    )}
                    {detail.billing && (
                      <div className="platform-detail-kv">
                        <span>Invoices</span>
                        <strong>{formatCount(detail.billing.open_invoices)} open · {formatMoney(detail.billing.outstanding_minor)} outstanding · {formatMoney(detail.billing.paid_minor)} paid</strong>
                      </div>
                    )}
                    {detail.mpesa && (
                      <div className="platform-detail-kv">
                        <span>M-Pesa</span>
                        <strong>{detail.mpesa.configured ? `Configured (${detail.mpesa.environment ?? "unknown"}) · ${formatCount(detail.mpesa.recent.length)} recent transaction(s)` : "Not configured"}</strong>
                      </div>
                    )}
                  </section>
                )}

                {detailTab === "activity" && (
                <>
                {canManage && (
                  <section className="platform-detail-section">
                    <h3>Administrative audit history</h3>
                    {!detail.admin_audit?.length ? (
                      <p className="platform-detail-empty">No tenant administration changes recorded.</p>
                    ) : detail.admin_audit.map((entry, index) => (
                      <div className="platform-detail-kv" key={entry.action + entry.created_at + index}>
                        <span>{entry.action.replaceAll("_", " ")}</span>
                        <strong>{formatDate(entry.created_at)}</strong>
                      </div>
                    ))}
                    <p className="platform-detail-help">Owner-only history of administrative changes. Sensitive values and customer message content are not displayed.</p>
                  </section>
                )}
                <section className="platform-detail-section">
                  <h3>Recent alerts</h3>
                  {detail.alerts.length === 0 ? (
                    <p className="platform-detail-empty">No workspace alerts recorded.</p>
                  ) : detail.alerts.map((alert) => (
                    <article className="platform-alert-row" key={alert.id}>
                      <Pill tone={severityTone(alert.severity)} label={alert.severity} />
                      <div>
                        <strong>{alert.title}</strong>
                        <small>{alert.category.replaceAll("_", " ")} · {relativeTime(alert.created_at)}</small>
                      </div>
                    </article>
                  ))}
                </section>

                <section className="platform-detail-section">
                  <h3>Recent webhook deliveries</h3>
                  {detail.recent_deliveries.length === 0 ? (
                    <p className="platform-detail-empty">No customer webhook deliveries recorded.</p>
                  ) : detail.recent_deliveries.map((delivery) => (
                    <div className="platform-detail-kv" key={delivery.id}>
                      <span>{delivery.event_type}</span>
                      <strong>{delivery.status} · {formatCount(delivery.attempt_count)} attempt(s){delivery.response_status ? ` · HTTP ${delivery.response_status}` : ""} · {relativeTime(delivery.created_at)}</strong>
                    </div>
                  ))}
                </section>
                </>
                )}
              </>
            ) : null}
            </div>

            <div className="platform-detail-note">
              <Users size={15} />
              <p>Last message activity: <strong>{relativeTime(selected.last_message_at)}</strong>. This view exposes aggregate counts only; customer names, phone numbers, message bodies and Meta credentials are not returned.</p>
            </div>

            <div className="modal-actions">
              <span className="modal-action-hint">{selected.is_member ? "You are a member of this workspace." : "This platform account is not a member of this workspace."}</span>
              {canManage && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    void (async () => {
                      if (!(await confirmDiscardProfileChanges())) return;
                      setSelected(null);
                      setBillingTenantId(selected.tenant_id);
                      setSection("billing");
                    })();
                  }}
                >
                  Manage billing &amp; plan <CircleDollarSign size={14} />
                </button>
              )}
              {selected.is_member ? (
                <a
                  className="btn btn-primary"
                  href={`/dashboard?tenant=${selected.tenant_id}`}
                  onClick={(event) => {
                    if (!profileHasUnsavedChanges && !profileSaving) return;
                    event.preventDefault();
                    const destination = event.currentTarget.href;
                    void (async () => {
                      if (await confirmDiscardProfileChanges()) window.location.assign(destination);
                    })();
                  }}
                >
                  Open client workspace <ArrowUpRight size={14} />
                </a>
              ) : (
                <button type="button" className="btn btn-secondary" disabled={profileSaving} onClick={() => void closeTenantDetails()}>Close</button>
              )}
            </div>
        </>}
      </Modal>
      {confirmElement}
    </div>
  );
}
