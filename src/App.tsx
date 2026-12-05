import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Session, User } from "@supabase/supabase-js";
import {
  Activity, ArrowLeft, ArrowUpRight, Bell, Check, ChevronDown, Code2, CreditCard,
  LayoutDashboard, LogOut, MessageCircle, Menu, Plus, RefreshCw, Search,
  Send, Settings2, ShieldCheck, Trash2, Users, UserRound, Settings as SettingsIcon, X, Zap, LoaderCircle, Eye, EyeOff, LockKeyhole, Mail, FileText,
  Download, FileImage, FileVideo, FileAudio, FileSpreadsheet, FileArchive, File as FileIcon, AlertCircle, Paperclip, PanelLeftClose, PanelLeftOpen,
} from "lucide-react";
import { isSupabaseConfigured, supabase } from "./lib/supabase";
import { normalizeEmail, isValidEmail, validatePassword } from "./lib/authValidation";
import { TurnstileWidget } from "./components/TurnstileWidget";
import { MetaBillingPanel } from "./MetaBillingPanel";

const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
import { clearWorkspaceUiState, readWorkspaceUiState, withTimeout, writeWorkspaceUiState } from "./lib/runtime.js";
import { clearUserMediaCache } from "./lib/mediaCache";
import { ErrorPage } from "./ErrorPages";
import type { DailyMessagePoint, OverviewMetrics } from "./dashboard/Overview";

const TemplatesPage = lazy(() => import("./TemplatesPage"));
const Overview = lazy(() => import("./dashboard/Overview"));
const PlatformConsole = lazy(() => import("./PlatformConsole"));
const LandingPage = lazy(() => import("./LandingPage"));
const PricingPage = lazy(() => import("./PricingPage"));
const ContactCsvImport = lazy(() => import("./ContactCsvImport"));
const BillingPage = lazy(() => import("./BillingPage"));
const TeamPage = lazy(() => import("./TeamPage"));
const UsagePage = lazy(() => import("./UsagePage"));
import { Brand, Empty, Modal, PageHeading, SetupRow, Status, useConfirm } from "./components/ui";

// Canonical public origin used for user-facing callback URLs (e.g. the Meta
// webhook). The webhook is served by the Vercel edge function deployed on the
// production domain, so it must never be derived from window.location.origin —
// doing so would show http://localhost:5173/... during local development.
const PUBLIC_APP_ORIGIN = "https://wap.mobiwave.co.ke";
const PUBLIC_API_BASE_URL = `${PUBLIC_APP_ORIGIN}/api/v1`;
const META_WEBHOOK_CALLBACK_URL = `${PUBLIC_APP_ORIGIN}/api/webhooks/whatsapp`;

type View = "Overview" | "Inbox" | "Contacts" | "Templates" | "Campaigns" | "Alerts" | "Integrations" | "Developers" | "Billing" | "Team" | "Usage" | "Profile" | "Settings";
type TierFeature = "inbox" | "contacts" | "templates" | "campaigns" | "api" | "webhooks";
const viewTierFeature: Partial<Record<View, TierFeature>> = {
  Inbox: "inbox", Contacts: "contacts", Templates: "templates", Campaigns: "campaigns", Developers: "api",
};
type Tenant = { id: string; name: string; slug: string; role: string };
type TenantPlan = {
  subscription_status: string | null;
  /** Mirrors the `state` key returned by public.platform_tenant_plan. */
  state?: "exempt" | "unassigned" | "active" | "trialing" | "grace" | "past_due" | "suspended" | "paused" | "canceled";
  can_send?: boolean;
  trial_ends_on?: string | null;
  grace_ends_on?: string | null;
  days_remaining?: number | null;
  currency?: string;
  monthly_price_minor?: number;
  monthly_messages_used?: number;
  starts_on?: string;
  tier: null | {
    name: string; description: string; feature_highlights: string[];
    feature_flags: Record<string, boolean>; max_team_members: number; monthly_message_limit: number;
  };
};
type MetaAllowance = {
  connected: boolean;
  phone_number_id?: string;
  waba_timezone?: string;
  period_start?: string;
  period_end?: string;
  free_limit: number;
  free_service_used?: number;
  free_service_remaining?: number;
  billable_delivered?: number;
  billable_by_category?: Record<string, number>;
  unknown_pricing?: number;
  has_pricing_data?: boolean;
  messaging_limit_tier?: string | null;
  quality_rating?: string | null;
  last_capability_update_at?: string | null;
};
type Contact = { id: string; phone_e164: string; display_name?: string; consent_status: string; consent_source?: string; consent_at?: string; opted_out_at?: string };
type ContactGroup = { id: string; name: string; description?: string | null; contact_count: number };
type Template = { id: string; meta_template_name: string; language_code: string; category: string; meta_status: string; components?: any[] };
type Campaign = { id: string; name: string; status: string; created_at: string; scheduled_at?: string | null; template_id?: string; template_parameters?: Array<{ type: string; parameters?: Array<{ type: string; text?: string }> }> };
type CampaignFailure = { id: string; error_code?: string; error_detail?: string; contacts?: { display_name?: string; phone_e164?: string } | null };
type Conversation = { id: string; status: string; assigned_to?: string | null; unread?: boolean; last_message_at?: string; contacts?: { display_name?: string; phone_e164: string } };
type TeamMember = { user_id: string; role: string; name: string; email: string };
type ConsentEvent = { id: string; previous_status?: string | null; consent_status: string; consent_source?: string | null; changed_at: string };
type ApiKey = { id: string; client_id?: string; name: string; key_prefix: string; scopes?: string[]; last_used_at?: string; expires_at?: string; revoked_at?: string; created_at: string };
type TenantWebhook = { id: string; name: string; endpoint_url: string; events: string[]; enabled: boolean; last_delivery_at?: string; last_status?: string; last_error?: string; created_at: string };
type WebhookDelivery = { id: string; webhook_id: string; event_type: string; status: string; attempt_count: number; response_status?: number; last_error?: string; created_at: string; delivered_at?: string };
type WorkspaceNotification = { id: string; category: string; severity: string; title: string; body: string; entity_type?: string | null; entity_id?: string | null; metadata?: Record<string, any>; created_at: string; read_at?: string | null };
type ChatMessage = { id: string; direction: string; actor_type: string; body?: string; status: string; created_at: string; is_note?: boolean; author_id?: string; message_type?: string; media_id?: string; filename?: string };
type TemplatePart = { componentIndex: number; type: string; text: string; variables: string[]; buttonIndex?: number };
function getTemplateParts(template?: Template): TemplatePart[] {
  return (template?.components ?? []).flatMap((component, componentIndex) => {
    const type = String(component?.type ?? "").toLowerCase();
    if (["body", "header"].includes(type) && typeof component?.text === "string") {
      const variables = [...component.text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((match) => match[1]);
      return variables.length ? [{ componentIndex, type, text: component.text, variables }] : [];
    }
    if (type === "buttons") return (component.buttons ?? []).flatMap((button: any, buttonIndex: number) => {
      if (String(button?.type).toUpperCase() !== "URL" || typeof button?.url !== "string") return [];
      const variables = [...button.url.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((match) => match[1]);
      return variables.length ? [{ componentIndex, type: "button", text: button.url, variables, buttonIndex }] : [];
    });
    return [];
  });
}
function getTemplateParameters(parts: TemplatePart[], values: Record<string, string>) {
  return parts.map((part) => ({
    type: part.type === "button" ? "button" : part.type,
    ...(part.type === "button" ? { sub_type: "url", index: String(part.buttonIndex ?? 0) } : {}),
    parameters: part.variables.map((_, index) => ({ type: "text", text: values[`${part.componentIndex}:${index}`] ?? "" })),
  }));
}
/* Renders the stored campaign parameter values into its template components. */
function campaignPreview(campaign: Campaign, template?: Template) {
  let parameterIndex = 0;
  const parameterComponent = (text: string) => {
    if (!/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(text)) return text;
    const parameters = campaign.template_parameters?.[parameterIndex]?.parameters ?? [];
    parameterIndex += 1;
    let index = 0;
    return text.replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, () => parameters[index++]?.text || "—");
  };
  const parts: Array<{ label: string; text: string }> = [];
  for (const component of template?.components ?? []) {
    const type = String(component?.type ?? "").toLowerCase();
    if (["header", "body", "footer"].includes(type) && typeof component?.text === "string") {
      parts.push({ label: type.toUpperCase(), text: parameterComponent(component.text) });
    }
    if (type === "buttons") {
      for (const button of component.buttons ?? []) {
        const label = String(button?.type ?? "button").replaceAll("_", " ").toUpperCase();
        const text = [button?.text, button?.url].filter(Boolean).join(" · ");
        parts.push({ label, text: text ? parameterComponent(text) : "—" });
      }
    }
  }
  return parts;
}
function formatMediaSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return bytes + " B";
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return (value < 10 ? value.toFixed(1) : Math.round(value)) + " " + units[unit];
}
function mediaExtension(name: string) {
  const match = name.toLowerCase().match(/\.([a-z0-9]{1,10})$/);
  return match?.[1] ?? "";
}
function mediaKind(type: string, mime: string, extension: string) {
  const normalized = type.toLowerCase();
  if (mime.startsWith("image/") || normalized === "image" || ["jpg", "jpeg", "png", "gif", "webp", "heic"].includes(extension)) return "image";
  if (mime.startsWith("video/") || normalized === "video" || ["mp4", "3gp", "3gpp", "mov", "webm"].includes(extension)) return "video";
  if (mime.startsWith("audio/") || normalized === "audio" || ["mp3", "m4a", "aac", "ogg", "opus", "amr", "wav"].includes(extension)) return "audio";
  return "document";
}
function MessageMedia({ mediaId, type, filename, tenantId, userId }: { mediaId: string; type: string; filename?: string; tenantId: string; userId: string }) {
  const [source, setSource] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ loaded: number; total: number | null } | null>(null);
  const [mimeType, setMimeType] = useState("");
  const [fileSize, setFileSize] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    abortRef.current?.abort();
    if (source) URL.revokeObjectURL(source);
  }, [source]);

  async function openMedia() {
    if (!supabase || loading || source) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    setProgress({ loaded: 0, total: null });
    try {
      const cacheKey = { tenantId, userId, mediaId };
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !session?.access_token) throw new Error("Your session has expired. Sign in again.");
      const endpoint = import.meta.env.VITE_SUPABASE_URL + "/functions/v1/meta-media";
      const requestHeaders = {
        Authorization: "Bearer " + session.access_token,
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
      };
      // Re-authorize on every open, including local cache hits.
      const authorization = await fetch(endpoint, {
        method: "POST",
        headers: requestHeaders,
        body: JSON.stringify({ tenant_id: tenantId, media_id: mediaId, authorize_only: true }),
        signal: controller.signal,
      });
      if (!authorization.ok) {
        let detail = "You no longer have access to this workspace attachment.";
        try { detail = (await authorization.json()).error || detail; } catch { /* keep safe default */ }
        throw new Error(detail);
      }
      const cached = await import("./lib/mediaCache").then(({ getCachedMedia }) => getCachedMedia(cacheKey));
      if (cached) {
        setMimeType(cached.type || "application/octet-stream");
        setFileSize(cached.size);
        setProgress({ loaded: cached.size, total: cached.size });
        setSource(URL.createObjectURL(cached));
        return;
      }
      const response = await fetch(endpoint, {
        method: "POST",
        headers: requestHeaders,
        body: JSON.stringify({ tenant_id: tenantId, media_id: mediaId, filename }),
        signal: controller.signal,
      });
      if (!response.ok) {
        let detail = "Attachment could not be retrieved.";
        try { detail = (await response.json()).error || detail; } catch { /* retain generic message */ }
        throw new Error(detail);
      }
      const contentType = (response.headers.get("content-type") || "application/octet-stream").split(";")[0].toLowerCase();
      const totalHeader = Number(response.headers.get("content-length") || 0);
      const maxBytes = 8 * 1024 * 1024;
      if (totalHeader > maxBytes) throw new Error("This attachment exceeds the 8 MB download limit.");
      if (!response.body) throw new Error("The attachment response did not contain a file.");
      const reader = response.body.getReader();
      const chunks: ArrayBuffer[] = [];
      let loaded = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          loaded += value.byteLength;
          if (loaded > maxBytes) {
            await reader.cancel();
            throw new Error("This attachment exceeds the 8 MB download limit.");
          }
          const chunk = new ArrayBuffer(value.byteLength);
          new Uint8Array(chunk).set(value);
          chunks.push(chunk);
          setProgress({ loaded, total: totalHeader > 0 ? totalHeader : null });
        }
      }
      if (!loaded) throw new Error("Meta returned an empty attachment.");
      const mediaBlob = new Blob(chunks, { type: contentType });
      setMimeType(contentType);
      setFileSize(mediaBlob.size);
      setProgress({ loaded, total: totalHeader > 0 ? totalHeader : loaded });
      const { cacheMedia } = await import("./lib/mediaCache");
      await cacheMedia({ ...cacheKey, blob: mediaBlob });
      setSource(URL.createObjectURL(mediaBlob));
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") {
        setError("Download cancelled.");
      } else {
        setError(cause instanceof Error ? cause.message : "Attachment could not be retrieved.");
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  }

  const label = filename?.trim() || (type === "image" ? "Image attachment" : type === "video" ? "Video attachment" : type === "audio" ? "Audio attachment" : "WhatsApp attachment");
  const extension = mediaExtension(label);
  const kind = mediaKind(type, mimeType, extension);
  const sizeLabel = formatMediaSize(fileSize);
  const progressPercent = progress?.total ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : null;
  const downloadLink = source ? <a className="message-media-icon-action" href={source} download={label === "WhatsApp attachment" ? "whatsapp-attachment" + (extension ? "." + extension : "") : label} aria-label={"Download " + label} title={"Download " + label}><Download size={17}/></a> : null;
  const fileIcon = kind === "image" ? <FileImage size={22}/> : kind === "video" ? <FileVideo size={22}/> : kind === "audio" ? <FileAudio size={22}/> : ["xls", "xlsx", "csv"].includes(extension) ? <FileSpreadsheet size={22}/> : ["zip", "rar", "7z"].includes(extension) ? <FileArchive size={22}/> : ["pdf", "doc", "docx", "txt", "rtf", "ppt", "pptx"].includes(extension) ? <FileText size={22}/> : <FileIcon size={22}/>;

  if (source && kind === "image") return <figure className="message-media-card"><div className="message-media-toolbar"><span>{label}</span>{downloadLink}</div><img className="message-media-image" src={source} alt={label}/>{sizeLabel && <figcaption>{sizeLabel}</figcaption>}</figure>;
  if (source && kind === "video") return <div className="message-media-card"><div className="message-media-toolbar"><span>{label}</span>{downloadLink}</div><video className="message-media-video" controls preload="metadata" playsInline src={source}/>{sizeLabel && <small>{sizeLabel}</small>}</div>;
  if (source && kind === "audio") return <div className="message-media-card"><div className="message-media-toolbar"><span>{label}</span>{downloadLink}</div><audio controls preload="metadata" src={source}/>{sizeLabel && <small>{sizeLabel}</small>}</div>;
  if (source) return <div className="message-media-file"><span className="message-media-file-icon">{fileIcon}</span><span className="message-media-file-copy"><strong>{label}</strong><small>{(extension ? extension.toUpperCase() + " · " : "Document · ") + (sizeLabel || "Ready to download")}</small></span>{downloadLink}</div>;

  return <div className="message-media-placeholder" aria-busy={loading}>
    <span className="message-media-file-icon">{fileIcon}</span>
    <div className="message-media-description"><strong>{label}</strong><small>{kind === "image" ? "Image" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : (extension ? extension.toUpperCase() + " document" : "File")} · shared in this conversation</small></div>
    {loading ? <div className="message-media-transfer" role="status" aria-live="polite">
      <div className="message-media-transfer-copy"><LoaderCircle size={14} className="media-spin"/><span>{progressPercent === null ? "Loading attachment…" : "Downloading… " + progressPercent + "%"}</span><button type="button" onClick={() => abortRef.current?.abort()} aria-label="Cancel download" title="Cancel download"><X size={14}/></button></div>
      <div className={"message-media-progress" + (progressPercent === null ? " indeterminate" : "")} role="progressbar" aria-label="Attachment download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent ?? undefined}><span style={progressPercent === null ? undefined : { width: progressPercent + "%" }}/></div>
      {progress?.loaded ? <small>{formatMediaSize(progress.loaded)}{progress.total ? " of " + formatMediaSize(progress.total) : " received"}</small> : null}
    </div> : <button type="button" className="message-media-icon-action" onClick={() => void openMedia()} aria-label={error ? "Retry download " + label : kind === "image" ? "View " + label : kind === "audio" ? "Play " + label : kind === "video" ? "Play " + label : "Download " + label} title={error ? "Retry" : kind === "image" ? "View image" : kind === "audio" ? "Play audio" : kind === "video" ? "Play video" : "Download file"}><Download size={17}/></button>}
    {error && <small className="media-error" role="alert"><AlertCircle size={13}/>{error}</small>}
  </div>;
}
function planStateLabel(plan: TenantPlan | null) {
  switch (plan?.state) {
    case "exempt": return "Legacy access · no plan assigned";
    case "trialing": return plan.days_remaining === 0 ? "Trial ends today" : `Trial · ${plan.days_remaining ?? 0} day(s) left`;
    case "grace": return plan.days_remaining === 0 ? "Grace period ends today" : `Payment grace · ${plan.days_remaining ?? 0} day(s) left`;
    case "active": return "Active subscription";
    case "past_due": return "Payment overdue · sending paused";
    case "suspended": return "Sending paused · suspended";
    case "paused": return "Sending paused · plan paused";
    case "canceled": return "Subscription canceled";
    case "unassigned": return "No subscription assigned";
    default: return plan?.subscription_status ?? "No plan assigned";
  }
}

/* Every dashboard view has a URL. The path is the source of truth, so a
   teammate can be sent straight to the Inbox or a campaign and the browser
   back button works. */
const VIEW_PATHS: Record<View, string> = {
  Overview: "/dashboard",
  Inbox: "/dashboard/inbox",
  Contacts: "/dashboard/contacts",
  Templates: "/dashboard/templates",
  Campaigns: "/dashboard/campaigns",
  Alerts: "/dashboard/alerts",
  Integrations: "/dashboard/integrations",
  Developers: "/dashboard/developers",
  Billing: "/dashboard/billing",
  Team: "/dashboard/team",
  Usage: "/dashboard/usage",
  Profile: "/dashboard/profile",
  Settings: "/dashboard/settings",
};

function viewFromPath(pathname: string): View | null {
  const normalised = pathname.replace(/\/+$/, "") || "/";
  const match = (Object.entries(VIEW_PATHS) as [View, string][]).find(([, path]) => path === normalised);
  return match ? match[0] : null;
}

const navigation: { section: string; items: { label: View; icon: typeof MessageCircle }[] }[] = [
  { section: "Workspace", items: [{ label: "Overview", icon: LayoutDashboard }] },
  {
    section: "Messaging",
    items: [
      { label: "Inbox", icon: MessageCircle },
      { label: "Contacts", icon: Users },
      { label: "Templates", icon: FileText },
      { label: "Campaigns", icon: Zap },
    ],
  },
  { section: "Administration", items: [{ label: "Integrations", icon: Settings2 }] },
  { section: "Developer tools", items: [{ label: "Developers", icon: Code2 }] },
  {
    section: "Account",
    items: [
      { label: "Profile", icon: UserRound },
      { label: "Team", icon: Users },
      { label: "Usage", icon: Activity },
      { label: "Billing", icon: CreditCard },
      { label: "Settings", icon: SettingsIcon },
    ],
  },
];

/* Adds one realtime message event to an existing 14-day series. */
function bumpDailyMessageSeries(series: DailyMessagePoint[], row: { direction?: string; created_at?: string }): DailyMessagePoint[] {
  if (!row.direction || !row.created_at) return series;
  const key = new Date(row.created_at).toISOString().slice(0, 10);
  const index = series.findIndex((day) => day.date === key);
  if (index === -1) return series;
  const next = series.slice();
  const day = next[index];
  next[index] = row.direction === "inbound"
    ? { ...day, inbound: day.inbound + 1 }
    : row.direction === "outbound"
      ? { ...day, outbound: day.outbound + 1 }
      : day;
  return next;
}

/* Compact relative timestamp used by the inbox conversation list. */
function relativeTime(value?: string): string {
  if (!value) return "No messages";
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.round(diff / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(value).toLocaleDateString();
}
export default function App() {
  // Restored once per mount. sessionStorage survives a reload of this tab (for
  // example after the browser discards and restores it) without leaking the
  // workspace position into other tabs.
  const restoredUi = useMemo(() => readWorkspaceUiState(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [routeVersion, setRouteVersion] = useState(0);
  const navigate = useCallback((path: string) => {
    if (window.location.pathname + window.location.search === path) return;
    window.history.pushState({}, "", path);
    setRouteVersion((value) => value + 1);
  }, []);
  const [authMode, setAuthMode] = useState<"signin" | "signup">(() => new URLSearchParams(window.location.search).get("mode") === "signup" ? "signup" : "signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [signupStep, setSignupStep] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [signupFullName, setSignupFullName] = useState("");
  const [signupPhone, setSignupPhone] = useState("");
  const [signupCode, setSignupCode] = useState("");
  const [signupCompanyName, setSignupCompanyName] = useState("");
  const [signupBusinessType, setSignupBusinessType] = useState("business");
  const [signupCountryCode, setSignupCountryCode] = useState("KE");
  const [signupWebsite, setSignupWebsite] = useState("");
  const [signupWorkspaceName, setSignupWorkspaceName] = useState("");
  const [signupWorkspaceSlug, setSignupWorkspaceSlug] = useState("");
  const [workspaceSlugStatus, setWorkspaceSlugStatus] = useState<"idle" | "checking" | "available" | "taken" | "error">("idle");
  const [signupTermsAccepted, setSignupTermsAccepted] = useState(false);
  const [signupPhoneVerified, setSignupPhoneVerified] = useState(false);
  const [forcePasswordSetup, setForcePasswordSetup] = useState(false);
  const [pendingPasswordUpdated, setPendingPasswordUpdated] = useState(false);
  const [confirmSignupPassword, setConfirmSignupPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmSignupPassword, setShowConfirmSignupPassword] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [user, setUser] = useState<User | null>(null);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [tenantId, setTenantId] = useState<string>(() => typeof restoredUi.tenantId === "string" ? restoredUi.tenantId : "");
  const [tenantLoading, setTenantLoading] = useState(true);
  const [tenantError, setTenantError] = useState("");
  const [tenantPlan, setTenantPlan] = useState<TenantPlan | null>(null);
  const [tenantPlanLoading, setTenantPlanLoading] = useState(false);
  const [tenantPlanError, setTenantPlanError] = useState("");
  const [metaAllowance, setMetaAllowance] = useState<MetaAllowance | null>(null);
  const [platformRole, setPlatformRole] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [desktopNavCollapsed, setDesktopNavCollapsed] = useState(() => {
    try { return window.localStorage.getItem("mobiwave:sidebar-collapsed") === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { window.localStorage.setItem("mobiwave:sidebar-collapsed", String(desktopNavCollapsed)); } catch { /* optional preference */ }
  }, [desktopNavCollapsed]);
  const [alertsDropdownOpen, setAlertsDropdownOpen] = useState(false);
  // The URL is the source of truth for which screen is open. `routeVersion`
  // is bumped on pushState and popstate so the memo re-reads location.
  const pathname = useMemo(() => window.location.pathname.replace(/\/+$/, "") || "/", [routeVersion]);
  const routedView = useMemo(() => viewFromPath(pathname), [pathname]);
  const view: View = routedView ?? "Overview";
  const goTo = useCallback((next: View) => {
    navigate(VIEW_PATHS[next]);
    setMobileNavOpen(false);
    setAlertsDropdownOpen(false);
  }, [navigate]);
  const [desktopNav, setDesktopNav] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setDesktopNav(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileNavOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileNavOpen]);
  
  useEffect(() => {
    if (!alertsDropdownOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && !target.closest(".alerts-dropdown") && !target.closest('button[aria-controls="workspace-notification-dropdown"]')) setAlertsDropdownOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setAlertsDropdownOpen(false); };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("mousedown", handleClickOutside); window.removeEventListener("keydown", closeOnEscape); };
  }, [alertsDropdownOpen]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const { confirm, confirmElement } = useConfirm();
  const noticeIsError = /(^could not\b|^failed\b|^error\b|^unable\b|^invalid\b|^not found\b|^not configured\b|^not allowed\b|^a background request failed\b|\b(?:rejected|denied|unavailable|could not|cannot|not allowed|not configured|not found|invalid|permission denied|duplicate|violates|did not|was not|not confirmed|no changes|edge function returned|non-2xx|network|unauthorized|forbidden|bad request|conflict|request failed|function invocation failed|failed to|fetch error|internal server error)\b|\b[1-9]\d* failed\b)/i.test(notice);
  useEffect(() => {
    if (!notice) return;
    // Only messages that ask the user to *do* something stay on screen.
    // Matching broad nouns such as "record" or "consent" kept harmless
    // confirmations ("Opt-in recorded and added to the consent history")
    // visible forever.
    const needsManualAttention = /^(could not|failed|error|unable|invalid|not found|not configured|not allowed|enter|select|record)\b|copy it now|copy the signing secret|copy the value|select and copy|will not be shown again|won't be shown again|record how and when|edge function|non-2xx|unauthorized|forbidden|network error/i.test(notice);
    if (needsManualAttention) return;
    const timeout = window.setTimeout(() => setNotice(""), noticeIsError ? 15000 : 8000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const [workspaceName, setWorkspaceName] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactGroups, setContactGroups] = useState<ContactGroup[]>([]);
  const [contactGroupMembers, setContactGroupMembers] = useState<Record<string, string[]>>({});
  const [contactGroupFilter, setContactGroupFilter] = useState("all");
  const [contactGroupName, setContactGroupName] = useState("");
  const [newContactGroupIds, setNewContactGroupIds] = useState<string[]>([]);
  const [contactGroupDescription, setContactGroupDescription] = useState("");
  const [contactGroupEditor, setContactGroupEditor] = useState("");
  const [editingContactGroup, setEditingContactGroup] = useState("");
  const [editingContactGroupName, setEditingContactGroupName] = useState("");
  const [totalContacts, setTotalContacts] = useState(0);
  const [contactPage, setContactPage] = useState(() => Number.isInteger(restoredUi.contactPage) && (restoredUi.contactPage ?? 0) >= 0 ? restoredUi.contactPage as number : 0);
  const [contactHasMore, setContactHasMore] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(null);
  const [campaignCounts, setCampaignCounts] = useState<{ total: number; queued: number; sending: number; sent: number; delivered: number; read: number; failed: number; unknown: number; skipped: number } | null>(null);
  const [campaignCountsLoading, setCampaignCountsLoading] = useState(false);
  const campaignDetailRequestId = useRef(0);
  const [campaignCountsError, setCampaignCountsError] = useState("");
  const [campaignFailures, setCampaignFailures] = useState<CampaignFailure[]>([]);
  const [dailyMessages, setDailyMessages] = useState<DailyMessagePoint[]>([]);
  const [overviewMetrics, setOverviewMetrics] = useState<OverviewMetrics | null>(null);
  const [overviewMetricsLoading, setOverviewMetricsLoading] = useState(false);
  const [overviewMetricsError, setOverviewMetricsError] = useState("");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationLimit, setConversationLimit] = useState(100);
  const [conversationHasMore, setConversationHasMore] = useState(false);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [conversationStatusFilter, setConversationStatusFilter] = useState(() => typeof restoredUi.statusFilter === "string" ? restoredUi.statusFilter : "open");
  const [conversationAssigneeFilter, setConversationAssigneeFilter] = useState(() => typeof restoredUi.assigneeFilter === "string" ? restoredUi.assigneeFilter : "all");
  const [conversationSearch, setConversationSearch] = useState("");
  const [debouncedConversationSearch, setDebouncedConversationSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedConversationSearch(conversationSearch), 300);
    return () => clearTimeout(timer);
  }, [conversationSearch]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [messageHasMore, setMessageHasMore] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const chatMessagesRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const scrollToLatestMessage = useRef(false);
  const tenantRequestId = useRef(0);
  const contactsRequestId = useRef(0);
  const contactGroupsRequestId = useRef(0);
  const workspaceRequestId = useRef(0);
  const inboxRequestId = useRef(0);
  const notificationRequestId = useRef(0);
  const messageRequestId = useRef(0);
  const overviewRequestId = useRef(0);
  const [selectedConversation, setSelectedConversation] = useState(() => typeof restoredUi.selectedConversation === "string" ? restoredUi.selectedConversation : "");
  useEffect(() => {
    writeWorkspaceUiState({
      tenantId,
      selectedConversation,
      statusFilter: conversationStatusFilter,
      assigneeFilter: conversationAssigneeFilter,
      contactPage,
    });
  }, [tenantId, selectedConversation, conversationStatusFilter, conversationAssigneeFilter, contactPage]);
  // The workspace search bar, the contact list and the campaign recipient
  // picker each own their query. A single shared value leaked the campaign
  // search term into the contact list when the user navigated back.
  const [contactSearch, setContactSearch] = useState("");
  const [debouncedContactSearch, setDebouncedContactSearch] = useState("");
  const [campaignSearch, setCampaignSearch] = useState("");
  const [debouncedCampaignSearch, setDebouncedCampaignSearch] = useState("");
  const [campaignRecipientGroupFilter, setCampaignRecipientGroupFilter] = useState("all");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedContactSearch(contactSearch), 300);
    return () => clearTimeout(timer);
  }, [contactSearch]);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedCampaignSearch(campaignSearch), 300);
    return () => clearTimeout(timer);
  }, [campaignSearch]);
  const [contactPhone, setContactPhone] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactOptIn, setContactOptIn] = useState(false);
  const [contactConsentSource, setContactConsentSource] = useState("");
  const [campaignName, setCampaignName] = useState("");
  const [showCampaignComposer, setShowCampaignComposer] = useState(false);
  const [campaignTemplate, setCampaignTemplate] = useState("");
  const [campaignVariableValues, setCampaignVariableValues] = useState<Record<string, string>>({});
  const [campaignContacts, setCampaignContacts] = useState<string[]>([]);
  const [campaignScheduledAt, setCampaignScheduledAt] = useState("");
  const [replyText, setReplyText] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadedMediaId, setUploadedMediaId] = useState("");
  const [uploadedMediaToken, setUploadedMediaToken] = useState("");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadXhrRef = useRef<XMLHttpRequest | null>(null);
  const [pendingSendKey, setPendingSendKey] = useState<{ fingerprint: string; key: string } | null>(null);
  const [composerMode, setComposerMode] = useState<"reply" | "note">("reply");
  const [searchContactHistory, setSearchContactHistory] = useState<{ contact: Contact; events: ConsentEvent[] } | null>(null);
  const [consentTarget, setConsentTarget] = useState("");
  const [consentRecordSource, setConsentRecordSource] = useState("");
  const [metaPhoneId, setMetaPhoneId] = useState("");
  const [metaWabaId, setMetaWabaId] = useState("");
  const [metaWabaTimezone, setMetaWabaTimezone] = useState("Africa/Nairobi");
  const [metaToken, setMetaToken] = useState("");
  const [metaAppSecret, setMetaAppSecret] = useState("");
  const [metaAppSecretSaved, setMetaAppSecretSaved] = useState(false);
  const [metaTokenSaved, setMetaTokenSaved] = useState(false);
  const [metaStatus, setMetaStatus] = useState<any>(null);
  const [metaWebhookToken, setMetaWebhookToken] = useState("");
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [developerTab, setDeveloperTab] = useState<"api" | "docs">("api");
  const developerApiTabRef = useRef<HTMLButtonElement>(null);
  const developerDocsTabRef = useRef<HTMLButtonElement>(null);
  const [apiKeyName, setApiKeyName] = useState("Production integration");
  const [apiKeyScopes, setApiKeyScopes] = useState<string[]>(["messages:send"]);
  const [newApiKey, setNewApiKey] = useState("");
  const [newApiKeyClientId, setNewApiKeyClientId] = useState("");
  const [webhooks, setWebhooks] = useState<TenantWebhook[]>([]);
  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDelivery[]>([]);
  const [notifications, setNotifications] = useState<WorkspaceNotification[]>([]);
  const [notificationUnread, setNotificationUnread] = useState(0);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationError, setNotificationError] = useState("");
  const [webhookName, setWebhookName] = useState("Support event receiver");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<string[]>(["message.inbound","message.status"]);
  const [newWebhookSecret, setNewWebhookSecret] = useState("");
  // Supabase Auth emits SIGNED_IN again whenever a tab is refocused (its
  // `_recoverAndRefresh` runs on `visibilitychange`). Replacing the `user`
  // object on every event would cascade into a full tenant + workspace reload.
  // Only a genuine identity change should invalidate workspace state.
  const signedInUserIdRef = useRef<string | null>(null);
  const currentUserRef = useRef<User | null>(null);
  const applyAuthState = useCallback((next: Session | null) => {
    setSession((previous) => (
      previous?.access_token === next?.access_token
      && previous?.refresh_token === next?.refresh_token
      && previous?.expires_at === next?.expires_at
        ? previous
        : next
    ));
    const nextUserId = next?.user?.id ?? null;
    const nextUser = next?.user ?? null;
    if (nextUserId !== signedInUserIdRef.current) {
      signedInUserIdRef.current = nextUserId;
      currentUserRef.current = nextUser;
      setUser(nextUser);
    } else if (nextUser && JSON.stringify(nextUser.user_metadata) !== JSON.stringify(currentUserRef.current?.user_metadata)) {
      // Auth metadata can change while the identity stays the same (e.g. the
      // signup_pending flag is cleared after workspace provisioning).
      currentUserRef.current = nextUser;
      setUser(nextUser);
    }
  }, []);
  useEffect(() => {
    if (!supabase) { setAuthLoading(false); return; }
    const authClient = supabase;
    let mounted = true;
    const restoreSession = async () => {
      try {
        const { data, error } = await authClient.auth.getSession();
        if (error) throw error;
        let restored = data.session;
        if (restored?.access_token) {
          // Do not trust a locally persisted token until Auth validates it.
          const validation = await authClient.auth.getUser(restored.access_token);
          if (validation.error || !validation.data.user) {
            const refreshed = await authClient.auth.refreshSession();
            if (refreshed.error || !refreshed.data.session) {
              await authClient.auth.signOut({ scope: "local" });
              restored = null;
            } else {
              restored = refreshed.data.session;
            }
          } else if (validation.data.user.id !== restored.user.id) {
            await authClient.auth.signOut({ scope: "local" });
            restored = null;
          } else {
            // getSession() may contain stale user metadata from local storage.
            // Use the server-validated user so completed signup is not reopened.
            restored = { ...restored, user: validation.data.user };
          }
        }
        if (mounted) applyAuthState(restored);
      } catch (error) {
        console.error("MobiWave WA session restoration failed:", error);
        // Fail closed: never load tenant data with an unvalidated session.
        await authClient.auth.signOut({ scope: "local" }).catch(() => undefined);
        if (mounted) {
          applyAuthState(null);
          setNotice("Your session could not be verified. Please sign in again.");
        }
      } finally {
        if (mounted) setAuthLoading(false);
      }
    };
    void restoreSession();
    const { data: listener } = authClient.auth.onAuthStateChange((event, next) => {
      applyAuthState(next);
      if (event === "SIGNED_OUT" && !next && window.location.pathname !== "/login") navigate("/login");

    });
    const onPopState = () => setRouteVersion((value) => value + 1);
    window.addEventListener("popstate", onPopState);
    const onRejection = (event: PromiseRejectionEvent) => {
      // A failed background request should warn, never blank the entire app.
      console.error("MobiWave WA background request failed:", event.reason);
      setNotice("A background request failed. Refresh if something looks out of date.");
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [applyAuthState, navigate]);
  // End inactive browser sessions after 30 minutes. Server-side token expiry and
  // refresh-token controls remain configured separately in Supabase Auth.
  useEffect(() => {
    if (!supabase || !session?.user?.id) return;
    const authClient = supabase;
    const idleTimeoutMs = 30 * 60 * 1000;
    let lastActivity = Date.now();
    let timeoutId: number | undefined;
    let expired = false;

    const expireIfIdle = () => {
      if (expired) return;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      const remaining = idleTimeoutMs - (Date.now() - lastActivity);
      if (remaining <= 0) {
        expired = true;
        void authClient.auth.signOut({ scope: "local" }).then(({ error }) => {
          if (error) console.error("Automatic idle sign-out failed:", error);
        });
        setNotice("You were signed out after 30 minutes of inactivity. Sign in again to continue.");
        return;
      }
      timeoutId = window.setTimeout(expireIfIdle, remaining);
    };
    const recordActivity = () => {
      if (expired) return;
      lastActivity = Date.now();
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(expireIfIdle, idleTimeoutMs);
    };
    const checkOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      expireIfIdle();
    };

    timeoutId = window.setTimeout(expireIfIdle, idleTimeoutMs);
    window.addEventListener("pointerdown", recordActivity, { passive: true });
    window.addEventListener("keydown", recordActivity);
    window.addEventListener("touchstart", recordActivity, { passive: true });
    window.addEventListener("scroll", recordActivity, { passive: true });
    document.addEventListener("visibilitychange", checkOnReturn);
    return () => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      window.removeEventListener("pointerdown", recordActivity);
      window.removeEventListener("keydown", recordActivity);
      window.removeEventListener("touchstart", recordActivity);
      window.removeEventListener("scroll", recordActivity);
      document.removeEventListener("visibilitychange", checkOnReturn);
    };
  }, [session?.user?.id]);
  useEffect(() => {
    setForcePasswordSetup(Boolean(user?.user_metadata?.signup_pending));
  }, [user?.id, user?.user_metadata?.signup_pending]);
  // Legacy dashboard paths redirect to the overview.
  useEffect(() => {
    if (pathname === "/workspace" || pathname === "/settings") navigate("/dashboard");
  }, [pathname, navigate]);
  // The browser tab title follows the open screen.
  useEffect(() => {
    document.title = view === "Overview" ? "MobiWave WA" : `${view} · MobiWave WA`;
  }, [view]);
  const loadTenants = useCallback(async () => {
    const requestId = ++tenantRequestId.current;
    if (!supabase || !user) {
      setTenants([]);
      setTenantId("");
      setPlatformRole(null);
      setTenantError("");
      setTenantLoading(false);
      return;
    }
    setTenantLoading(true);
    setTenantError("");
    try {
      const [membershipResult, platformResult] = await withTimeout(Promise.all([
        supabase.from("tenant_members").select("tenant_id,role").eq("user_id", user.id),
        supabase.from("platform_admins").select("role").eq("user_id", user.id).limit(1),
      ]), "Loading business accounts");
      if (requestId !== tenantRequestId.current) return;
      if (platformResult.error) console.warn("Platform access lookup unavailable:", platformResult.error.message);
      setPlatformRole(platformResult.data?.[0]?.role ?? null);
      if (membershipResult.error) {
        setTenantError(membershipResult.error.message);
        setNotice("Could not load business accounts: " + membershipResult.error.message);
        setTenantLoading(false);
        return;
      }
      const memberships = membershipResult.data ?? [];
      const tenantIds = [...new Set(memberships.map((row: any) => row.tenant_id))];
      const tenantResult = tenantIds.length
        ? await withTimeout(supabase.from("tenants").select("id,name,slug").in("id", tenantIds), "Loading business accounts")
        : { data: [], error: null };
      if (requestId !== tenantRequestId.current) return;
      if (tenantResult.error) {
        setTenantError(tenantResult.error.message);
        setNotice("Could not load business accounts: " + tenantResult.error.message);
        setTenantLoading(false);
        return;
      }
      const tenantsById = new Map((tenantResult.data ?? []).map((tenant: any) => [tenant.id, tenant]));
      const mapped = memberships.flatMap((membership: any) => {
        const tenant = tenantsById.get(membership.tenant_id);
        return tenant ? [{ ...tenant, role: membership.role }] : [];
      }) as Tenant[];
      const requestedTenant = new URLSearchParams(window.location.search).get("tenant");
      setTenants(mapped);
      setTenantId((current) => {
        const preferred = requestedTenant && mapped.some((t) => t.id === requestedTenant) ? requestedTenant : current;
        return mapped.some((t) => t.id === preferred) ? preferred : mapped[0]?.id ?? "";
      });
      setTenantLoading(false);
    } catch (error) {
      if (requestId !== tenantRequestId.current) return;
      console.error("MobiWave WA business account lookup failed:", error);
      const message = error instanceof Error ? error.message : "Network request failed.";
      setTenantError(message);
      setNotice("Could not load business accounts: " + message);
      setTenantLoading(false);
    }
  }, [user]);
  // Wait for the session check: running with a not-yet-loaded user would clear
  // the restored tenant and force a second full workspace load on every mount.
  useEffect(() => { if (!authLoading) void loadTenants(); }, [loadTenants, authLoading]);
  useEffect(() => { setProfileName(String(user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? "")); }, [user]);
  const previousTenantRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousTenantRef.current;
    previousTenantRef.current = tenantId;
    // On the first run after a reload `tenantId` is the restored value, so
    // there is nothing to clear. Only an actual workspace switch resets state.
    // Only a genuine switch between two real workspaces resets the view state.
    if (!previous || !tenantId || previous === tenantId) return;
    // Invalidate outstanding reads before clearing tenant-scoped state. This
    // prevents a slow response from the previous workspace repopulating the UI.
    contactsRequestId.current++;
    contactGroupsRequestId.current++;
    workspaceRequestId.current++;
    inboxRequestId.current++;
    notificationRequestId.current++;
    messageRequestId.current++;
    overviewRequestId.current++;
    campaignDetailRequestId.current++;
    uploadXhrRef.current?.abort();
    // Preserve the newly selected tenant while clearing prior-tenant UI
    // selections. Removing the whole key here would lose the workspace choice
    // on reload.
    writeWorkspaceUiState({ tenantId, selectedConversation: "", statusFilter: "open", assigneeFilter: "all", contactPage: 0 });
    setNotice("");
    setTenantPlan(null);
    setTenantPlanError("");
    setTenantPlanLoading(true);
    setMetaAllowance(null);
    setContacts([]); setContactsLoading(false); setTotalContacts(0); setContactPage(0); setContactHasMore(false);
    setContactGroups([]); setContactGroupMembers({}); setContactGroupFilter("all"); setContactGroupName(""); setContactGroupDescription(""); setContactGroupEditor(""); setEditingContactGroup(""); setEditingContactGroupName(""); setCampaignRecipientGroupFilter("all");
    setTemplates([]); setCampaigns([]); setConversations([]); setTeamMembers([]); setMessages([]);
    setDailyMessages([]); setOverviewMetrics(null); setOverviewMetricsError("");
    setSelectedCampaign(null); setCampaignCounts(null); setCampaignCountsLoading(false); setCampaignCountsError(""); setCampaignFailures([]);
    setSelectedConversation(""); setConversationLimit(100); setConversationHasMore(false); setMessageHasMore(false); setLoadingOlderMessages(false);
    setContactSearch(""); setDebouncedContactSearch(""); setCampaignSearch(""); setDebouncedCampaignSearch(""); setCampaignRecipientsPage(0);
    setCampaignContacts([]); setCampaignTemplate(""); setCampaignVariableValues({}); setCampaignScheduledAt(""); setCampaignName(""); setShowCampaignComposer(false);
    setConsentTarget(""); setConsentRecordSource(""); setSearchContactHistory(null);
    setReplyText(""); setSelectedFile(null); setUploadedMediaId(""); setUploadedMediaToken(""); setUploadProgress(null); setPendingSendKey(null); setComposerMode("reply");
    setMetaPhoneId(""); setMetaWabaId(""); setMetaWabaTimezone("Africa/Nairobi"); setMetaStatus(null);
    setMetaToken(""); setMetaAppSecret(""); setMetaAppSecretSaved(false); setMetaTokenSaved(false); setMetaWebhookToken("");
    setApiKeys([]); setNewApiKey(""); setNewApiKeyClientId(""); setWebhooks([]); setWebhookDeliveries([]); setNewWebhookSecret("");
    setNotifications([]); setNotificationUnread(0);
  }, [tenantId]);
  useEffect(() => {
    let current = true;
    if (!tenantId) { setTenantPlan(null); setTenantPlanError(""); setTenantPlanLoading(false); return; }
    if (!supabase) { setTenantPlan(null); setTenantPlanError("Subscription access could not be verified."); setTenantPlanLoading(false); return; }
    setTenantPlanLoading(true);
    setTenantPlanError("");
    withTimeout(supabase.rpc("platform_tenant_plan", { p_tenant_id: tenantId }), "Loading plan")
      .then(({ data, error }: { data?: any; error?: any }) => {
        if (!current) return;
        setTenantPlan(error ? null : data as TenantPlan);
        setTenantPlanError(error ? "Subscription access could not be verified. Refresh and try again." : "");
        setTenantPlanLoading(false);
      })
      .catch((cause) => {
        if (current) {
          setTenantPlan(null);
          setTenantPlanError(cause instanceof Error ? cause.message : "Subscription access could not be verified. Refresh and try again.");
          setTenantPlanLoading(false);
        }
      });
    return () => { current = false; };
  }, [tenantId]);
  useEffect(() => {
    let current = true;
    if (!supabase || !tenantId) { setMetaAllowance(null); return; }
    withTimeout(supabase.rpc("tenant_meta_allowance", { p_tenant_id: tenantId }), "Loading message allowance")
      .then(({ data, error }: { data?: any; error?: any }) => {
        if (!current) return;
        setMetaAllowance(error ? null : data as MetaAllowance);
      })
      .catch(() => { if (current) setMetaAllowance(null); });
    return () => { current = false; };
  }, [tenantId]);
  const activeTenant = tenants.find((t) => t.id === tenantId);
  const isAdmin = activeTenant ? ["owner", "admin"].includes(activeTenant.role) : false;
  const canAgent = activeTenant ? ["owner", "admin", "agent"].includes(activeTenant.role) : false;
  const tierFeatureAvailable = useCallback((feature: TierFeature) => {
    // Mirror private.tenant_feature_enabled exactly, so the navigation never
    // offers a screen the database would refuse to load.
    // Entitlements must fail closed while the plan is loading or if the
    // lookup fails. The database remains the enforcement boundary, but the
    // client UI must not advertise restricted capabilities during uncertainty.
    if (tenantPlanLoading || !tenantPlan) return false;
    if (tenantPlan.state === "exempt") return true;
    if (!tenantPlan.state || !["active", "trialing", "grace", "past_due"].includes(tenantPlan.state)) return false;
    return tenantPlan.tier?.feature_flags?.[feature] === true;
  }, [tenantPlan, tenantPlanLoading]);
  useEffect(() => {
    // Keep a deep-linked view mounted while the plan lookup is pending. The
    // navigation remains locked during this interval, but redirect only after
    // the backend has confirmed that the active plan does not include it.
    if (tenantLoading || tenantPlanLoading) return;
    const feature = viewTierFeature[view];
    if (feature && !tierFeatureAvailable(feature)) {
      navigate("/dashboard");
      setNotice(tenantPlanError ? "We could not verify this workspace’s subscription access. Refresh the dashboard and try again." : "That capability is not included in this workspace’s active tier.");
    }
  }, [view, tenantLoading, tenantPlanLoading, tenantPlanError, tierFeatureAvailable, navigate]);
  const loadContactGroups = useCallback(async () => {
    const requestId = ++contactGroupsRequestId.current;
    if (!supabase || !tenantId) { setContactGroups([]); return; }
    try {
      const { data, error } = await withTimeout(
        supabase.from("contact_groups").select("id,name,description,contact_group_members(count)").eq("tenant_id", tenantId).order("name", { ascending: true }),
        "Loading contact groups"
      );
      if (requestId !== contactGroupsRequestId.current) return;
      if (error) { setNotice("Could not load contact groups: " + error.message); return; }
      setContactGroups((data ?? []).map((group: any) => ({
        id: group.id, name: group.name, description: group.description,
        contact_count: Number(group.contact_group_members?.[0]?.count ?? 0),
      })));
    } catch (cause) {
      if (requestId !== contactGroupsRequestId.current) return;
      setNotice(cause instanceof Error ? cause.message : "Contact groups could not be loaded. Refresh and try again.");
    }
  }, [tenantId]);
  useEffect(() => { void loadContactGroups(); }, [loadContactGroups]);

  const loadContacts = useCallback(async () => {
    const requestId = ++contactsRequestId.current;
    if (!supabase || !tenantId) { setContacts([]); setContactHasMore(false); setTotalContacts(0); setContactsLoading(false); return; }
    setContactsLoading(true);
    const start = contactPage * 100;
    let query = (supabase.from("contacts") as any).select(contactGroupFilter === "all" ? "id,phone_e164,display_name,consent_status,consent_source,consent_at,opted_out_at" : "id,phone_e164,display_name,consent_status,consent_source,consent_at,opted_out_at,contact_group_members!inner(group_id)", { count: "exact" }).eq("tenant_id", tenantId).order("created_at", { ascending: false }).range(start, start + 99);
    if (contactGroupFilter !== "all") query = query.eq("contact_group_members.group_id", contactGroupFilter);
    const term = debouncedContactSearch.trim().replace(/[(),.*%_\\]/g, " ").trim();
    if (term) query = query.or(`display_name.ilike.%${term}%,phone_e164.ilike.%${term}%`);
    try {
      const { data, error, count } = await withTimeout(query, "Loading contacts") as { data: any[] | null; error: { message: string } | null; count: number | null };
      if (requestId !== contactsRequestId.current) return;
      if (error) { setNotice("Could not load contacts: " + error.message); return; }
      const pageContacts = (data ?? []) as Contact[];
      setContacts(pageContacts);
      if (pageContacts.length) {
        const { data: memberships, error: membershipError } = await withTimeout(
          supabase.from("contact_group_members").select("contact_id,group_id").eq("tenant_id", tenantId).in("contact_id", pageContacts.map((contact) => contact.id)),
          "Loading contact group memberships"
        );
        if (requestId !== contactsRequestId.current) return;
        if (membershipError) setNotice("Contacts loaded, but group memberships could not be loaded: " + membershipError.message);
        else {
          const nextMemberships: Record<string, string[]> = {};
          for (const membership of memberships ?? []) (nextMemberships[membership.contact_id] ??= []).push(membership.group_id);
          setContactGroupMembers(nextMemberships);
        }
      } else setContactGroupMembers({});
      setTotalContacts(count ?? 0);
      setContactHasMore(start + (data?.length ?? 0) < (count ?? 0));
    } catch (cause) {
      if (requestId !== contactsRequestId.current) return;
      console.error("MobiWave WA contact load failed:", cause);
      setNotice(cause instanceof Error ? cause.message : "Contacts could not be loaded. Check your connection and refresh.");
      setContacts([]);
      setTotalContacts(0);
      setContactHasMore(false);
    } finally {
      if (requestId === contactsRequestId.current) setContactsLoading(false);
    }
  }, [tenantId, contactPage, debouncedContactSearch, contactGroupFilter]);
  useEffect(() => { void loadContacts(); }, [loadContacts]);

  async function createContactGroup(event: FormEvent) {
    event.preventDefault();
    if (!supabase || !tenantId || !user || !contactGroupName.trim()) return;
    setBusy(true);
    const { error } = await supabase.from("contact_groups").insert({ tenant_id: tenantId, name: contactGroupName.trim(), description: contactGroupDescription.trim() || null, created_by: user.id });
    setBusy(false);
    if (error) { setNotice(error.code === "23505" ? "A group with that name already exists." : "Could not create contact group: " + error.message); return; }
    setContactGroupName(""); setContactGroupDescription(""); setNotice("Contact group created.");
    await loadContactGroups();
  }

  async function saveContactGroupName(group: ContactGroup) {
    if (!supabase || !tenantId || !editingContactGroupName.trim()) return;
    const { error } = await supabase.from("contact_groups").update({ name: editingContactGroupName.trim() }).eq("tenant_id", tenantId).eq("id", group.id);
    if (error) { setNotice(error.code === "23505" ? "A group with that name already exists." : "Could not rename group: " + error.message); return; }
    setEditingContactGroup(""); setEditingContactGroupName(""); setNotice("Contact group renamed.");
    await loadContactGroups();
  }

  async function deleteContactGroup(group: ContactGroup) {
    if (!supabase || !tenantId) return;
    const confirmed = await confirm({ title: "Delete this contact group?", description: `“${group.name}” will be deleted. Contacts remain in your workspace; only their membership in this group is removed.`, confirmLabel: "Delete group", destructive: true });
    if (!confirmed) return;
    const { error } = await supabase.from("contact_groups").delete().eq("tenant_id", tenantId).eq("id", group.id);
    if (error) { setNotice("Could not delete contact group: " + error.message); return; }
    if (contactGroupFilter === group.id) setContactGroupFilter("all");
    if (campaignRecipientGroupFilter === group.id) setCampaignRecipientGroupFilter("all");
    setContactGroupEditor(""); setNotice("Contact group deleted. Contacts were not deleted.");
    await Promise.all([loadContactGroups(), loadContacts()]);
  }

  async function toggleContactGroup(contactId: string, groupId: string, checked: boolean) {
    if (!supabase || !tenantId || !user) return;
    const current = contactGroupMembers[contactId] ?? [];
    if (current.includes(groupId) === checked) return;
    const result = checked
      ? await supabase.from("contact_group_members").insert({ tenant_id: tenantId, group_id: groupId, contact_id: contactId, added_by: user.id })
      : await supabase.from("contact_group_members").delete().eq("tenant_id", tenantId).eq("group_id", groupId).eq("contact_id", contactId);
    if (result.error) { setNotice("Could not update group membership: " + result.error.message); return; }
    setContactGroupMembers((currentMap) => ({ ...currentMap, [contactId]: checked ? [...(currentMap[contactId] ?? []), groupId] : (currentMap[contactId] ?? []).filter((id) => id !== groupId) }));
    await loadContactGroups();
  }
  // The campaign composer needs its own list: only contacts with recorded
  // opt-in are eligible, and it must not be affected by the contact list's
  // search term or page.
  const [campaignRecipients, setCampaignRecipients] = useState<Contact[]>([]);
  const [campaignRecipientsTotal, setCampaignRecipientsTotal] = useState(0);
  const [campaignRecipientsHasMore, setCampaignRecipientsHasMore] = useState(false);
  const [campaignRecipientsPage, setCampaignRecipientsPage] = useState(0);
  const [campaignRecipientsLoading, setCampaignRecipientsLoading] = useState(false);
  const campaignRecipientsRequestId = useRef(0);
  const loadCampaignRecipients = useCallback(async () => {
    const requestId = ++campaignRecipientsRequestId.current;
    if (!supabase || !tenantId) {
      setCampaignRecipients([]);
      setCampaignRecipientsTotal(0);
      setCampaignRecipientsHasMore(false);
      setCampaignRecipientsLoading(false);
      return;
    }
    setCampaignRecipientsLoading(true);
    const start = campaignRecipientsPage * 100;
    let query = (supabase.from("contacts") as any)
      .select(campaignRecipientGroupFilter === "all" ? "id,phone_e164,display_name,consent_status" : "id,phone_e164,display_name,consent_status,contact_group_members!inner(group_id)", { count: "exact" })
      .eq("tenant_id", tenantId)
      .eq("consent_status", "opted_in")
      .order("created_at", { ascending: false })
      .range(start, start + 99);
    const term = debouncedCampaignSearch.trim().replace(/[(),.*%_\\]/g, " ").trim();
    if (campaignRecipientGroupFilter !== "all") query = query.eq("contact_group_members.group_id", campaignRecipientGroupFilter);
    if (term) query = query.or(`display_name.ilike.%${term}%,phone_e164.ilike.%${term}%`);
    try {
      const { data, error, count } = await withTimeout(query, "Loading campaign recipients") as { data: any[] | null; error: { message: string } | null; count: number | null };
      if (requestId !== campaignRecipientsRequestId.current) return;
      if (error) { setNotice("Could not load campaign recipients: " + error.message); return; }
      setCampaignRecipients((data ?? []) as Contact[]);
      setCampaignRecipientsTotal(count ?? 0);
      setCampaignRecipientsHasMore(start + (data?.length ?? 0) < (count ?? 0));
    } catch (cause) {
      if (requestId !== campaignRecipientsRequestId.current) return;
      console.error("MobiWave WA campaign recipient load failed:", cause);
      setNotice(cause instanceof Error ? cause.message : "Campaign recipients could not be loaded. Check your connection and refresh.");
      setCampaignRecipients([]);
    } finally {
      if (requestId === campaignRecipientsRequestId.current) setCampaignRecipientsLoading(false);
    }
  }, [tenantId, campaignRecipientsPage, debouncedCampaignSearch, campaignRecipientGroupFilter]);
  useEffect(() => { void loadCampaignRecipients(); }, [loadCampaignRecipients]);
  const loadOverviewMetrics = useCallback(async () => {
    const requestId = ++overviewRequestId.current;
    if (!supabase || !tenantId) { setOverviewMetrics(null); setOverviewMetricsError(""); setDailyMessages([]); setOverviewMetricsLoading(false); return; }
    setOverviewMetricsLoading(true);
    try {
      const { data, error } = await withTimeout(supabase.rpc("get_tenant_overview", { p_tenant_id: tenantId }), "Loading dashboard metrics");
      if (requestId !== overviewRequestId.current) return;
      const result = data as (OverviewMetrics & { daily_messages?: Array<{ date: string; label: string; inbound: number; outbound: number }> }) | null;
      if (error || !result || !result.contacts || !result.conversations || !Array.isArray(result.daily_messages)) {
        setOverviewMetrics(null);
        setOverviewMetricsError("Dashboard metrics could not be loaded. Refresh or ask an administrator to check database access.");
        setDailyMessages([]);
        console.error("MobiWave WA overview metrics failed:", error?.message ?? "Invalid metric response");
        return;
      }
      const values = [result.contacts.total, result.contacts.opted_in, result.contacts.opted_out, result.conversations.total, result.conversations.open, result.conversations.pending, result.conversations.resolved, result.conversations.unread, result.unfinished_campaigns, result.approved_templates, ...result.daily_messages.flatMap((day) => [day.inbound, day.outbound])];
      if (!values.every((value) => Number.isFinite(Number(value)))) {
        setOverviewMetrics(null); setOverviewMetricsError("Dashboard metrics returned invalid values. Refresh or ask an administrator to check database access."); setDailyMessages([]); return;
      }
      setOverviewMetrics({
        contacts: { total: Number(result.contacts.total), opted_in: Number(result.contacts.opted_in), opted_out: Number(result.contacts.opted_out) },
        conversations: { total: Number(result.conversations.total), open: Number(result.conversations.open), pending: Number(result.conversations.pending), resolved: Number(result.conversations.resolved), unread: Number(result.conversations.unread) },
        unfinished_campaigns: Number(result.unfinished_campaigns),
        approved_templates: Number(result.approved_templates),
      });
      setDailyMessages(result.daily_messages.map((day) => ({ date: day.date, label: day.label, inbound: Number(day.inbound), outbound: Number(day.outbound) })));
      setOverviewMetricsError("");
    } catch (cause) {
      if (requestId !== overviewRequestId.current) return;
      console.error("MobiWave WA overview metrics request failed:", cause);
      setOverviewMetrics(null); setOverviewMetricsError("Dashboard metrics could not be loaded. Refresh or ask an administrator to check database access."); setDailyMessages([]);
    } finally {
      if (requestId === overviewRequestId.current) setOverviewMetricsLoading(false);
    }
  }, [tenantId]);
  const validatedRestoredConversationRef = useRef(false);
  const loadWorkspace = useCallback(async () => {
    const requestId = ++workspaceRequestId.current;
    if (!supabase || !tenantId) {
      overviewRequestId.current++;
      setContacts([]); setTemplates([]); setCampaigns([]); setConversations([]); setTeamMembers([]);
      setMetaStatus(null); setMetaPhoneId(""); setMetaWabaId(""); setMetaWabaTimezone("Africa/Nairobi"); setMetaWebhookToken(""); setApiKeys([]); setWebhooks([]); setWebhookDeliveries([]); setDailyMessages([]); setOverviewMetrics(null); setOverviewMetricsError(""); return;
    }
    setOverviewMetrics(null);
    setOverviewMetricsError("");
    const overviewPromise = loadOverviewMetrics();
    setLoading(true);
    try {
      const results = await withTimeout(Promise.all([
        supabase.from("wa_templates").select("id,meta_template_name,language_code,category,meta_status,components").eq("tenant_id", tenantId).order("meta_template_name"),
        supabase.from("campaigns").select("id,name,status,created_at,scheduled_at,template_id,template_parameters").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(100),
        supabase.from("conversations").select("id,status,assigned_to,last_message_at,contacts!conversations_contact_same_tenant_fk(display_name,phone_e164)").eq("tenant_id", tenantId).order("last_message_at", { ascending: false }).limit(100),
        supabase.from("meta_integrations").select("phone_number_id,waba_id,display_phone_number,verified,enabled,verified_name,last_error_code,last_health_check_at,webhook_verified_at,webhook_verification_source,waba_timezone,messaging_limit_tier,quality_rating").eq("tenant_id", tenantId).maybeSingle(),
        supabase.from("tenant_api_keys").select("id,client_id,name,key_prefix,scopes,last_used_at,expires_at,revoked_at,created_at").eq("tenant_id", tenantId).order("created_at", { ascending: false }),
        supabase.from("tenant_webhooks").select("id,name,endpoint_url,events,enabled,last_delivery_at,last_status,last_error,created_at").eq("tenant_id", tenantId).order("created_at", { ascending: false }),
      ]), "Loading workspace");
      if (requestId !== workspaceRequestId.current) return;
      const [t, ca, co, mi, ak, wh] = results;
      if (t.error || ca.error || co.error || mi.error || ak.error || wh.error) setNotice("Could not load business account data. Please refresh and try again.");
      setTemplates((t.data ?? []) as Template[]);
      setCampaigns((ca.data ?? []) as Campaign[]);
      const [teamResponse, readResponse] = await withTimeout(Promise.all([
        supabase.functions.invoke("team-members", { body: { tenant_id: tenantId } }),
        user ? supabase.from("conversation_reads").select("conversation_id,last_read_at").eq("tenant_id", tenantId).eq("user_id", user.id) : Promise.resolve({ data: [], error: null }),
      ]), "Loading collaboration details");
      if (requestId !== workspaceRequestId.current) return;
      const readAt = new Map<string, number>((readResponse.data ?? []).map((row: any) => [String(row.conversation_id), new Date(row.last_read_at).getTime()]));
      setTeamMembers((teamResponse.data?.members ?? []) as TeamMember[]);
      const freshConversations = ((co.data ?? []) as any[]).map((conversation: any) => ({
        ...conversation,
        unread: Boolean(conversation.last_message_at && new Date(conversation.last_message_at).getTime() > (readAt.get(conversation.id) ?? 0)),
      })) as Conversation[];
      setConversations((current) => {
        const rows = [...freshConversations, ...current.filter((row) => !freshConversations.some((fresh) => fresh.id === row.id))];
        return [...new Map(rows.map((row) => [row.id, row])).values()].sort((a, b) => new Date(b.last_message_at ?? 0).getTime() - new Date(a.last_message_at ?? 0).getTime()).slice(0, Math.max(100, current.length));
      });
      setConversationHasMore((current) => current || (co.data?.length ?? 0) === 100);
      if (teamResponse.error || readResponse.error) setNotice("Inbox collaboration details could not be loaded. Refresh and try again.");
      setMetaStatus(mi.data);
      setMetaPhoneId(mi.data?.phone_number_id ?? "");
      setMetaWabaId(mi.data?.waba_id ?? "");
      setMetaWabaTimezone(mi.data?.waba_timezone ?? "Africa/Nairobi");
      setApiKeys((ak.data ?? []) as ApiKey[]);
      setWebhooks((wh.data ?? []) as TenantWebhook[]);
      const { data: deliveryRows, error: deliveryError } = await withTimeout(supabase.from("webhook_deliveries").select("id,webhook_id,event_type,status,attempt_count,response_status,last_error,created_at,delivered_at").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(50), "Loading webhook history");
      if (requestId !== workspaceRequestId.current) return;
      if (deliveryError) setNotice("Could not load webhook delivery history: " + deliveryError.message);
      setWebhookDeliveries((deliveryRows ?? []) as WebhookDelivery[]);
      if (!validatedRestoredConversationRef.current) {
        validatedRestoredConversationRef.current = true;
        setSelectedConversation((current: any) => current && freshConversations.some((fresh) => fresh.id === current) ? current : "");
      }
      await overviewPromise;
    } catch (cause) {
      if (requestId !== workspaceRequestId.current) return;
      console.error("MobiWave WA workspace load failed:", cause);
      setNotice(cause instanceof Error ? cause.message : "We could not load business account data. Check your connection and refresh.");
    } finally {
      if (requestId === workspaceRequestId.current) setLoading(false);
    }
  }, [tenantId, user, loadOverviewMetrics]);
  useEffect(() => { void loadWorkspace(); }, [loadWorkspace]);
  useEffect(() => {
    if (!supabase || !tenantId || !isAdmin) { setMetaAppSecretSaved(false); setMetaTokenSaved(false); return; }
    let active = true;
    withTimeout(supabase.functions.invoke("meta-config", { body: { tenant_id: tenantId, action: "status" } }), "Loading connection status")
      .then(({ data, error }: { data?: any; error?: any }) => {
        if (active && !error && data?.ok === true) {
          setMetaAppSecretSaved(data.app_secret_configured === true);
          setMetaTokenSaved(data.access_token_configured === true);
        }
      })
      .catch(() => { if (active) { setMetaAppSecretSaved(false); setMetaTokenSaved(false); } });
    return () => { active = false; };
  }, [tenantId, isAdmin]);
  const loadNotifications = useCallback(async () => {
    const requestId = ++notificationRequestId.current;
    if (!supabase || !tenantId) {
      setNotifications([]); setNotificationUnread(0); setNotificationError(""); setNotificationLoading(false);
      return;
    }
    setNotificationLoading(true);
    try {
      const { data, error } = await withTimeout(supabase.functions.invoke("notification-center", { body: { tenant_id: tenantId, action: "list", limit: 50 } }), "Loading alerts");
      if (requestId !== notificationRequestId.current) return;
      if (error || data?.error || !Array.isArray(data?.notifications) || !Number.isFinite(Number(data?.unread_count))) {
        setNotificationError(data?.error ?? error?.message ?? "Notifications could not be loaded. Try again.");
        return;
      }
      setNotifications((data.notifications as WorkspaceNotification[]).slice().sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      setNotificationUnread(Number(data.unread_count));
      setNotificationError("");
    } catch (cause) {
      if (requestId !== notificationRequestId.current) return;
      console.error("MobiWave WA alert load failed:", cause);
      setNotificationError(cause instanceof Error ? cause.message : "Notifications could not be loaded. Try again.");
    } finally {
      if (requestId === notificationRequestId.current) setNotificationLoading(false);
    }
  }, [tenantId]);
  useEffect(() => { setNotifications([]); setNotificationUnread(0); setNotificationError(""); void loadNotifications(); }, [loadNotifications]);
  useEffect(() => {
    if (!supabase || !tenantId) return;
    const client = supabase;
    const channel = client.channel(`workspace-alerts-${tenantId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "workspace_notifications", filter: `tenant_id=eq.${tenantId}` }, () => {
        void loadNotifications();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "workspace_notification_reads", filter: `tenant_id=eq.${tenantId}` }, () => {
        void loadNotifications();
      })
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [tenantId, loadNotifications]);
  async function markNotificationRead(id: string) {
    if (!supabase || !tenantId) return;
    const { data, error } = await supabase.functions.invoke("notification-center", { body: { tenant_id: tenantId, action: "mark_read", notification_id: id } });
    if (error || data?.error || !Array.isArray(data?.notifications) || !Number.isFinite(Number(data?.unread_count))) { setNotice(data?.error ?? error?.message ?? "Alert acknowledgement was not confirmed. Refresh the alerts list before retrying."); return; }
    await loadNotifications();
  }
  async function markAllNotificationsRead() {
    if (!supabase || !tenantId) return;
    const { data, error } = await supabase.functions.invoke("notification-center", { body: { tenant_id: tenantId, action: "mark_all_read" } });
    if (error || data?.error || !Array.isArray(data?.notifications) || !Number.isFinite(Number(data?.unread_count))) { setNotice(data?.error ?? error?.message ?? "Bulk alert acknowledgement was not confirmed. Refresh the alerts list before retrying."); return; }
    await loadNotifications();
  }
  
  const handleViewAllAlerts = () => {
    goTo("Alerts");
    setAlertsDropdownOpen(false);
  };
  

  const loadInbox = useCallback(async (limit = conversationLimit, append = false) => {
    const requestId = ++inboxRequestId.current;
    if (!supabase || !tenantId || !user) return;
    const start = append ? Math.max(0, limit - 100) : 0;
    const pageSize = limit - start;
    try {
      const [conversationResult] = await withTimeout(Promise.all([
        supabase.from("conversations").select("id,status,assigned_to,last_message_at,contacts!conversations_contact_same_tenant_fk(display_name,phone_e164)").eq("tenant_id", tenantId).order("last_message_at", { ascending: false }).range(start, limit),
      ]), "Refreshing the inbox");
      if (requestId !== inboxRequestId.current) return;
      if (conversationResult.error) { setNotice("Could not refresh the inbox. Check your connection and retry."); return; }
      const pageRows = (conversationResult.data ?? []).slice(0, pageSize) as any[];
      setConversationHasMore((conversationResult.data?.length ?? 0) > pageSize);
      const { data: readRows, error: readError } = pageRows.length
        ? await withTimeout(supabase.from("conversation_reads").select("conversation_id,last_read_at").eq("tenant_id", tenantId).eq("user_id", user.id).in("conversation_id", pageRows.map((row) => row.id)), "Refreshing inbox read state")
        : { data: [], error: null };
      if (requestId !== inboxRequestId.current) return;
      if (readError) { setNotice("Could not refresh inbox read state. Check your connection and retry."); return; }
      const readAt = new Map<string, number>((readRows ?? []).map((row: any) => [String(row.conversation_id), new Date(row.last_read_at).getTime()]));
      const loaded = pageRows.map((conversation: any) => ({
        ...conversation,
        unread: Boolean(conversation.last_message_at && new Date(conversation.last_message_at).getTime() > (readAt.get(conversation.id) ?? 0)),
      })) as Conversation[];
      setConversations((current) => {
        const rows = append ? [...current, ...loaded] : [...loaded, ...current.filter((row) => !loaded.some((fresh) => fresh.id === row.id))];
        return [...new Map(rows.map((row) => [row.id, row])).values()].sort((a, b) => new Date(b.last_message_at ?? 0).getTime() - new Date(a.last_message_at ?? 0).getTime()).slice(0, limit);
      });
    } catch (cause) {
      if (requestId !== inboxRequestId.current) return;
      console.error("MobiWave WA inbox refresh failed:", cause);
      setNotice(cause instanceof Error ? cause.message : "Could not refresh the inbox. Check your connection and retry.");
    }
  }, [tenantId, user?.id, conversationLimit]);
  const loadMessages = useCallback(async () => {
    const requestId = ++messageRequestId.current;
    setLoadingOlderMessages(false);
    if (!supabase || !tenantId || !selectedConversation) { setMessages([]); setMessageHasMore(false); return; }
    try {
      const [messageResult, noteResult] = await withTimeout(Promise.all([
        supabase.from("messages").select("id,direction,actor_type,body,status,created_at,message_type,metadata").eq("tenant_id", tenantId).eq("conversation_id", selectedConversation).order("created_at", { ascending: false }).limit(200),
        supabase.from("conversation_notes").select("id,body,author_id,created_at").eq("tenant_id", tenantId).eq("conversation_id", selectedConversation).order("created_at", { ascending: false }).limit(200),
      ]), "Loading conversation history");
      if (requestId !== messageRequestId.current) return;
      if (messageResult.error || noteResult.error) setNotice(messageResult.error?.message ?? noteResult.error?.message ?? "Could not load conversation history.");
      setMessageHasMore((messageResult.data?.length ?? 0) === 200 || (noteResult.data?.length ?? 0) === 200);
      const messageRows = (messageResult.data ?? []).reverse().map((message: any) => ({ ...message, is_note: false, media_id: message.metadata?.media_id, filename: message.metadata?.filename })) as ChatMessage[];
      const noteRows = (noteResult.data ?? []).reverse().map((note: any) => ({ ...note, direction: "inbound", actor_type: "Internal note", status: "", is_note: true })) as ChatMessage[];
      scrollToLatestMessage.current = true;
      setMessages([...messageRows, ...noteRows].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()));
    } catch (cause) {
      if (requestId !== messageRequestId.current) return;
      console.error("MobiWave WA conversation load failed:", cause);
      setNotice(cause instanceof Error ? cause.message : "Could not load conversation history. Check your connection and retry.");
      setMessages([]);
      setMessageHasMore(false);
    }
  }, [tenantId, selectedConversation]);
  useEffect(() => {
    if (!scrollToLatestMessage.current || !chatMessagesRef.current) return;
    chatMessagesRef.current.scrollTop = chatMessagesRef.current.scrollHeight;
    scrollToLatestMessage.current = false;
  }, [messages]);
  const loadOlderMessages = useCallback(async () => {
    if (!supabase || !tenantId || !selectedConversation || !messages.length || loadingOlderMessages) return;
    const requestId = ++messageRequestId.current;
    setLoadingOlderMessages(true);
    const before = messages[0].created_at;
    try {
      const [messageResult, noteResult] = await withTimeout(Promise.all([
        supabase.from("messages").select("id,direction,actor_type,body,status,created_at,message_type,metadata").eq("tenant_id", tenantId).eq("conversation_id", selectedConversation).lt("created_at", before).order("created_at", { ascending: false }).limit(200),
        supabase.from("conversation_notes").select("id,body,author_id,created_at").eq("tenant_id", tenantId).eq("conversation_id", selectedConversation).lt("created_at", before).order("created_at", { ascending: false }).limit(200),
      ]), "Loading earlier messages");
      if (requestId !== messageRequestId.current) return;
      if (messageResult.error || noteResult.error) setNotice(messageResult.error?.message ?? noteResult.error?.message ?? "Could not load earlier conversation history.");
      const messageRows = (messageResult.data ?? []).reverse().map((message: any) => ({ ...message, is_note: false, media_id: message.metadata?.media_id, filename: message.metadata?.filename })) as ChatMessage[];
      const noteRows = (noteResult.data ?? []).reverse().map((note: any) => ({ ...note, direction: "inbound", actor_type: "Internal note", status: "", is_note: true })) as ChatMessage[];
      setMessages((current) => [...messageRows, ...noteRows, ...current].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()));
      setMessageHasMore((messageResult.data?.length ?? 0) === 200 || (noteResult.data?.length ?? 0) === 200);
    } catch (cause) {
      if (requestId !== messageRequestId.current) return;
      console.error("MobiWave WA earlier-message load failed:", cause);
      setNotice(cause instanceof Error ? cause.message : "Could not load earlier conversation history. Check your connection and retry.");
    } finally {
      if (requestId === messageRequestId.current) setLoadingOlderMessages(false);
    }
  }, [tenantId, selectedConversation, messages, loadingOlderMessages]);
  useEffect(() => { void loadMessages(); }, [loadMessages]);
  // The subscription is scoped to the tenant only. Keeping selectedConversation
  // out of the dependency list avoids tearing down and re-subscribing the whole
  // channel on every conversation click; refs give handlers the latest values.
  const selectedConversationRef = useRef(selectedConversation);
  selectedConversationRef.current = selectedConversation;
  const loadInboxRef = useRef(loadInbox);
  loadInboxRef.current = loadInbox;
  const loadOverviewMetricsRef = useRef(loadOverviewMetrics);
  loadOverviewMetricsRef.current = loadOverviewMetrics;
  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;
  const markConversationReadRef = useRef<(id: string) => void>(() => {});
  markConversationReadRef.current = markConversationRead;
  const realtimeRefreshTimer = useRef<number | null>(null);
  const scheduleRealtimeRefresh = useCallback(() => {
    if (realtimeRefreshTimer.current !== null) window.clearTimeout(realtimeRefreshTimer.current);
    realtimeRefreshTimer.current = window.setTimeout(() => {
      realtimeRefreshTimer.current = null;
      void loadInboxRef.current();
      void loadOverviewMetricsRef.current();
    }, 250);
  }, []);
  useEffect(() => {
    if (!supabase || !tenantId) return;
    const client = supabase;
    const channel = client.channel(`inbox-${tenantId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "conversations", filter: `tenant_id=eq.${tenantId}` }, () => { scheduleRealtimeRefresh(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `tenant_id=eq.${tenantId}` }, (payload) => {
        const row = payload.new as { conversation_id?: string; direction?: string; created_at?: string };
        if (payload.eventType === "INSERT") setDailyMessages((series) => bumpDailyMessageSeries(series, row));
        scheduleRealtimeRefresh();
        const currentId = selectedConversationRef.current;
        if (row?.conversation_id === currentId) { void loadMessagesRef.current(); void markConversationReadRef.current(currentId); }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "contacts", filter: `tenant_id=eq.${tenantId}` }, () => { void loadOverviewMetricsRef.current(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "campaigns", filter: `tenant_id=eq.${tenantId}` }, () => { void loadOverviewMetricsRef.current(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "wa_templates", filter: `tenant_id=eq.${tenantId}` }, () => { void loadOverviewMetricsRef.current(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "conversation_reads", filter: `tenant_id=eq.${tenantId}` }, () => { void loadOverviewMetricsRef.current(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "conversation_notes", filter: `tenant_id=eq.${tenantId}` }, (payload) => {
        const row = payload.new as { conversation_id?: string };
        if (row?.conversation_id === selectedConversationRef.current) void loadMessagesRef.current();
      })
      .subscribe();
    return () => {
      if (realtimeRefreshTimer.current !== null) window.clearTimeout(realtimeRefreshTimer.current);
      void client.removeChannel(channel);
    };
  }, [tenantId, scheduleRealtimeRefresh]);
  useEffect(() => { if (selectedConversation) void markConversationRead(selectedConversation); }, [selectedConversation, tenantId, user?.id]);
  useEffect(() => {
    uploadXhrRef.current?.abort();
    setSelectedFile(null);
    setUploadedMediaId("");
    setUploadedMediaToken("");
    setUploadProgress(null);
  }, [selectedConversation, tenantId]);
  useEffect(() => { window.scrollTo(0, 0); }, [view]);
  function continueSignupPersonal(event: FormEvent) {
    event.preventDefault();
    if (!isValidEmail(normalizeEmail(email))) { setNotice("Enter a valid work email address."); return; }
    if (signupFullName.trim().length < 2 || signupFullName.trim().length > 120) { setNotice("Enter your full name."); return; }
    if (!/^\+[1-9][0-9]{7,14}$/.test(signupPhone.trim())) { setNotice("Enter your phone number in international format, for example +2547XXXXXXXX."); return; }
    setSignupStep(1);
    setNotice("");
  }
  async function signupRequest(payload: Record<string, unknown>) {
    if (!supabase) throw new Error("Authentication service is unavailable.");
    const { data, error } = await supabase.functions.invoke("signup-verification", { body: payload });
    if (error || !data?.ok) throw new Error(data?.error || "Signup verification could not be completed. Try again.");
    return data;
  }
  function resetAuthChallenge() {
    setCaptchaToken("");
    setCaptchaResetKey((value) => value + 1);
  }
  async function checkWorkspaceSlug() {
    const slug = signupWorkspaceSlug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug) || !supabase) {
      setWorkspaceSlugStatus("idle");
      return;
    }
    setWorkspaceSlugStatus("checking");
    try {
      const { data, error } = await supabase.functions.invoke("signup-verification", { body: { action: "check_slug", workspaceSlug: slug } });
      if (error || !data?.ok) { setWorkspaceSlugStatus("error"); return; }
      setWorkspaceSlugStatus(data.available ? "available" : "taken");
    } catch {
      setWorkspaceSlugStatus("error");
    }
  }
  async function sendSignupOtp(event?: FormEvent) {
    event?.preventDefault();
    if (!supabase) return;
    if (!TURNSTILE_SITE_KEY) { setNotice("Signup verification is not configured yet. Please try again later."); return; }
    const normalizedEmail = normalizeEmail(email);
    const slug = signupWorkspaceSlug.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) { setNotice("Enter a valid work email address."); return; }
    if (signupFullName.trim().length < 2 || signupFullName.trim().length > 120) { setNotice("Enter your full name."); return; }
    if (!/^\+[1-9][0-9]{7,14}$/.test(signupPhone.trim())) { setNotice("Enter your phone number in international format, for example +2547XXXXXXXX."); return; }
    if (signupCompanyName.trim().length < 2 || signupWorkspaceName.trim().length < 2 || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)) {
      setNotice("Enter your company and workspace details. The workspace URL must use 3–64 lowercase letters, numbers or hyphens."); return;
    }
    if (!signupTermsAccepted) { setNotice("Accept the Terms of Service and Privacy Policy to continue."); return; }
    const slugCheck = await signupRequest({ action: "check_slug", workspaceSlug: slug });
    if (!slugCheck.available) { setWorkspaceSlugStatus("taken"); setNotice("That workspace URL is already in use. Choose another URL."); return; }
    setWorkspaceSlugStatus("available");
    if (!captchaToken) { setNotice("Complete the bot-protection check before continuing."); return; }
    setBusy(true); setNotice("");
    try {
      const challenge = await signupRequest({
        action: "send", captchaToken, email: normalizedEmail, fullName: signupFullName.trim(),
        phone: signupPhone.trim(), companyName: signupCompanyName.trim(), businessType: signupBusinessType,
        countryCode: signupCountryCode, website: signupWebsite.trim(), workspaceName: signupWorkspaceName.trim(),
        workspaceSlug: slug, termsAccepted: true, privacyPolicyVersion: "2026-12-02",
      });
      setSignupStep(2);
      setNotice(challenge.message || "Verification code sent. It expires in five minutes.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not send the verification code.");
    } finally {
      setBusy(false);
      resetAuthChallenge();
    }
  }
  async function verifySignupOtp(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    if (!/^\d{6}$/.test(signupCode.trim())) { setNotice("Enter the six-digit code sent to your phone."); return; }
    if (!captchaToken) { setNotice("Complete the bot-protection check before verifying your phone."); return; }
    setBusy(true); setNotice("");
    try {
      await signupRequest({ action: "verify", captchaToken, email: normalizeEmail(email), phone: signupPhone.trim(), code: signupCode.trim() });
      setSignupPhoneVerified(true);
      setSignupStep(3);
      setNotice("Phone number verified. Continue to create your account.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Phone verification could not be completed.");
    } finally {
      setBusy(false);
      resetAuthChallenge();
    }
  }
  async function createSignupAccount(event: FormEvent) {
    event.preventDefault();
    if (!supabase || !signupPhoneVerified) return;
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) { setNotice("Enter a valid work email address."); return; }
    if (!captchaToken) { setNotice("Complete the bot-protection check before creating your account."); return; }
    setBusy(true); setNotice("");
    try {
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const bootstrapBytes = crypto.getRandomValues(new Uint8Array(64));
      const bootstrapPassword = Array.from(bootstrapBytes, (byte) => alphabet[byte % alphabet.length]).join("");
      const result = await supabase.auth.signUp({
        email: normalizedEmail,
        password: bootstrapPassword,
        options: {
          captchaToken,
          emailRedirectTo: PUBLIC_APP_ORIGIN + "/login",
          data: {
            signup_pending: true,
            full_name: signupFullName.trim(),
            phone: signupPhone.trim(),
            company_name: signupCompanyName.trim(),
            business_type: signupBusinessType,
            country_code: signupCountryCode,
            website: signupWebsite.trim() || null,
            workspace_name: signupWorkspaceName.trim(),
          },
        },
      });
      if (result.error) {
        setNotice("Account creation could not be completed. Check your details or try again shortly.");
        return;
      }
      if (result.data.session) {
        setForcePasswordSetup(true);
        setNotice("Email verified. Set a password to finish securing your account.");
        return;
      }
      setSignupStep(4);
      setNotice("Phone verified. Check your email to confirm your account before signing in.");
    } catch (error) {
      console.error("MobiWave WA signup request failed:", error);
      setNotice("Account creation could not be completed. Try again shortly.");
    } finally {
      setBusy(false);
      resetAuthChallenge();
    }
  }
  async function finishPendingSignup(event: FormEvent) {
    event.preventDefault();
    if (!supabase || !user) return;
    const passwordIssue = validatePassword(newPassword);
    if (passwordIssue) { setNotice(passwordIssue); return; }
    if (newPassword !== confirmSignupPassword) { setNotice("The passwords do not match."); return; }
    setBusy(true); setNotice("");
    try {
      if (!pendingPasswordUpdated) {
        const { error: passwordError } = await supabase.auth.updateUser({ password: newPassword });
        if (passwordError) {
          const code = String((passwordError as { code?: string }).code ?? "");
          const message = String(passwordError.message ?? "").toLowerCase();
          if (code === "same_password" || message.includes("different from the old password")) {
            setNotice("That is already your current password. Choose a different password to secure this account.");
          } else if (code === "weak_password" || message.includes("password should")) {
            setNotice("Choose a stronger password. Use at least 12 characters and avoid a password you have used before.");
          } else if (code === "over_request_rate_limit" || message.includes("rate limit")) {
            setNotice("Too many password attempts. Wait a few minutes, then try again.");
          } else {
            console.error("Pending signup password update failed:", passwordError);
            setNotice("We couldn't save your password. Check your connection and try again. Your account setup has not been completed.");
          }
          return;
        }
        setPendingPasswordUpdated(true);
      }

      const { data, error } = await supabase.functions.invoke("signup-verification", { body: { action: "complete" } });
      let completionMessage = typeof data?.error === "string" ? data.error : "";
      if (error && !completionMessage) {
        const response = (error as { context?: unknown }).context;
        if (response instanceof Response) {
          try {
            const payload = await response.clone().json();
            if (typeof payload?.error === "string") completionMessage = payload.error;
          } catch { /* use the safe fallback below */ }
        }
      }
      if (error || !data?.ok || !data?.tenant?.id) {
        console.error("Pending signup workspace completion failed:", error ?? data);
        setNotice(completionMessage || (error
          ? "Your password is saved, but we couldn't finish creating the workspace because the setup service could not be reached. Your progress is safe. Select Finish setup to retry."
          : "Your password is saved, but workspace setup is not complete. Your progress is safe. Select Finish setup to retry."));
        return;
      }

      // The database transaction clears signup_pending. Fetch the authoritative
      // Auth user before navigating so stale local metadata cannot reopen this form.
      const { data: refreshed, error: refreshError } = await supabase.auth.getUser();
      if (refreshError || !refreshed.user || refreshed.user.user_metadata?.signup_pending === true) {
        console.error("Signup completed but refreshed Auth metadata is not yet current:", refreshError);
        setNotice("Your workspace is ready, but account status is still syncing. Refresh this page in a moment; do not create another account.");
        return;
      }
      currentUserRef.current = refreshed.user;
      setUser(refreshed.user);
      setNewPassword("");
      setConfirmSignupPassword("");
      setPendingPasswordUpdated(false);
      setForcePasswordSetup(false);
      window.location.replace("/dashboard");
    } catch (error) {
      console.error("Pending signup completion failed:", error);
      setNotice(pendingPasswordUpdated
        ? "Your password is saved, but workspace setup could not be completed. Select Finish setup to retry."
        : "Account setup could not be completed. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) { setNotice("Enter a valid work email address."); return; }
    if (authMode === "signup") {
      const passwordIssue = validatePassword(password);
      if (passwordIssue) { setNotice(passwordIssue); return; }
    }
    if (TURNSTILE_SITE_KEY && !captchaToken) { setNotice("Complete the bot-protection check before continuing."); return; }

    setBusy(true); setNotice("");
    try {
      const result = await supabase.auth.signInWithPassword({ email: normalizedEmail, password, options: { captchaToken: captchaToken || undefined } });
      if (result.error) {
        setNotice("Sign-in could not be completed. Check your details or try again shortly.");
      } else if (result.data.user?.user_metadata?.signup_pending === true) {
        setForcePasswordSetup(true);
        setNotice("Set a password to finish securing your account.");
      } else {
        setNotice("Signed in.");
        navigate("/dashboard");
      }
    } catch (error) {
      console.error("MobiWave WA authentication request failed:", error);
      setNotice("Could not reach the authentication service. Check your connection and try again.");
    } finally {
      setBusy(false);
      setCaptchaToken("");
      setCaptchaResetKey((value) => value + 1);
    }
  }
  async function sendPasswordReset(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) { setNotice("Enter a valid account email address first."); return; }
    if (TURNSTILE_SITE_KEY && !captchaToken) { setNotice("Complete the bot-protection check before requesting a reset."); return; }

    setBusy(true); setNotice("");
    try {
      await supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: PUBLIC_APP_ORIGIN + "/login",
        captchaToken: captchaToken || undefined,
      });
      setNotice("If an account exists for that email, a password-reset link will be sent.");
    } catch (error) {
      console.error("MobiWave WA password-reset request failed:", error);
      setNotice("If an account exists for that email, a password-reset link will be sent.");
    } finally {
      setBusy(false);
      setCaptchaToken("");
      setCaptchaResetKey((value) => value + 1);
    }
  }
  async function createWorkspace(event: FormEvent) {
    event.preventDefault(); if (!supabase) return;
    const name = workspaceName.trim();
    const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    if (slug.length < 3) { setNotice("Use a business name that produces at least 3 URL characters."); return; }
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("create-workspace", { body: { name, slug } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true || !data?.tenant?.id) { setNotice(data?.error ?? error?.message ?? "Business setup did not return a confirmed workspace. Refresh and check your accounts before retrying."); return; }
    setWorkspaceName(""); setNotice("Business account created."); await loadTenants();
  }
  async function addContact(event: FormEvent) {
    event.preventDefault(); if (!supabase || !tenantId || !user) return;
    if (contactOptIn && !contactConsentSource.trim()) { setNotice("Record how and when consent was obtained before marking a contact opted in."); return; }
    setBusy(true);
    const { data: insertedContact, error } = await supabase.from("contacts").insert({
      tenant_id: tenantId, phone_e164: contactPhone.trim(), display_name: contactName.trim() || null,
      consent_status: contactOptIn ? "opted_in" : "unknown", consent_source: contactOptIn ? contactConsentSource.trim() : null,
      consent_at: contactOptIn ? new Date().toISOString() : null,
    }).select("id").single();
    if (error) { setBusy(false); setNotice(error.message); return; }
    let membershipError: { message: string } | null = null;
    if (newContactGroupIds.length) {
      const memberships = newContactGroupIds.map((groupId) => ({
        tenant_id: tenantId, group_id: groupId, contact_id: insertedContact.id, added_by: user?.id,
      }));
      const result = await supabase.from("contact_group_members").insert(memberships);
      membershipError = result.error;
    }
    setBusy(false);
    setContactPhone(""); setContactName(""); setContactOptIn(false); setContactConsentSource(""); setNewContactGroupIds([]);
    setNotice(membershipError ? "Contact added, but group assignment failed: " + membershipError.message : "Contact added" + (newContactGroupIds.length ? " and assigned to selected group(s)." : "."));
    await Promise.all([loadWorkspace(), loadContactGroups()]);
  }
  async function optOut(contact: Contact) {
    if (!supabase) return;
    const confirmed = await confirm({
      title: "Suppress this contact?",
      description: `${contact.display_name || contact.phone_e164} will be excluded from every campaign and their consent status becomes opted out.`,
      confirmLabel: "Suppress contact",
      destructive: true,
    });
    if (!confirmed) return;
    const { data, error } = await supabase.rpc("record_contact_consent", {
      p_tenant_id: tenantId, p_contact_id: contact.id, p_status: "opted_out",
      p_source: "Suppressed by business account user",
    }).maybeSingle();
    setNotice(error ? error.message : data ? "Contact opted out and suppressed from campaigns." : "Contact was not found in this workspace; no changes were made."); await loadWorkspace();
  }
  async function recordOptIn(contact: Contact, event: FormEvent) {
    event.preventDefault();
    if (!supabase || !tenantId || !consentRecordSource.trim()) return;
    const { data, error } = await supabase.rpc("record_contact_consent", {
      p_tenant_id: tenantId, p_contact_id: contact.id, p_status: "opted_in",
      p_source: consentRecordSource.trim(),
    }).maybeSingle();
    setNotice(error ? "Could not record consent: " + error.message : data ? "Opt-in recorded and added to the consent history." : "Contact was not found in this workspace; no consent change was made.");
    setConsentTarget(""); setConsentRecordSource(""); await loadWorkspace();
  }
  async function showConsentHistory(contact: Contact) {
    if (!supabase || !tenantId) return;
    const { data, error } = await supabase.from("contact_consent_events").select("id,previous_status,consent_status,consent_source,changed_at").eq("tenant_id", tenantId).eq("contact_id", contact.id).order("changed_at", { ascending: false }).limit(50);
    if (error) { setNotice("Could not load consent history: " + error.message); return; }
    setSearchContactHistory({ contact, events: (data ?? []) as ConsentEvent[] });
  }
  async function createCampaign(event: FormEvent) {
    event.preventDefault(); if (!supabase || !user) return;
    const chosen = campaignContacts;
    if (!chosen.length) { setNotice("Select at least one contact with recorded opt-in consent."); return; }
    if (!campaignTemplate) { setNotice("Select an approved Meta template."); return; }
    const selected = templates.find((template) => template.id === campaignTemplate);
    if (selected?.components?.some((component) => String(component?.type).toLowerCase() === "header" && component?.format && String(component.format).toUpperCase() !== "TEXT")) {
      setNotice("This template uses a media header. Uploading template header media is not available in this campaign composer yet."); return;
    }
    const parts = getTemplateParts(selected);
    if (parts.some((part) => part.variables.some((_, index) => !campaignVariableValues[`${part.componentIndex}:${index}`]?.trim()))) {
      setNotice("Fill in every template variable before saving this campaign."); return;
    }
    const parameters = getTemplateParameters(parts, campaignVariableValues);
    const scheduledAt = campaignScheduledAt ? new Date(campaignScheduledAt) : null;
    if (scheduledAt && Number.isNaN(scheduledAt.getTime())) { setNotice("Choose a valid schedule date and time."); return; }
    if (scheduledAt && scheduledAt.getTime() <= Date.now()) { setNotice("Choose a future date and time, or leave scheduling blank to create a manual draft."); return; }
    setBusy(true);
    const { data: campaign, error } = await supabase.from("campaigns").insert({ tenant_id: tenantId, name: campaignName.trim(), template_id: campaignTemplate, template_parameters: parameters, created_by: user.id, status: "draft", scheduled_at: scheduledAt ? scheduledAt.toISOString() : null }).select("id").single();
    if (error) { setBusy(false); setNotice(error.message); return; }
    const { error: recipientError } = await supabase.from("campaign_recipients").insert(chosen.map((contactId) => ({ tenant_id: tenantId, campaign_id: campaign.id, contact_id: contactId, status: "queued" })));
    if (recipientError) {
      // Do not leave a misleading, empty draft when the recipient batch failed.
      const { error: rollbackError } = await supabase.from("campaigns").delete().eq("tenant_id", tenantId).eq("id", campaign.id);
      setBusy(false);
      setNotice(rollbackError
        ? "Recipients could not be added and the incomplete draft could not be removed. Contact support before retrying: " + recipientError.message
        : "Recipients could not be added. The incomplete campaign draft was removed: " + recipientError.message);
    } else {
      setBusy(false);
      setCampaignName("");
      setCampaignContacts([]);
      setCampaignVariableValues({});
      setCampaignScheduledAt("");
      setShowCampaignComposer(false);
      setNotice(scheduledAt
        ? "Campaign scheduled for " + scheduledAt.toLocaleString() + " with " + chosen.length + " selected contacts. It will start automatically and send in batches."
        : "Campaign draft created with " + chosen.length + " selected contacts. Consent is checked again immediately before sending.");
    }
    await loadWorkspace();
  }
  async function launchCampaign(campaignId: string) {
    if (!supabase) return;
    const confirmed = await confirm({
      title: "Send this campaign now?",
      description: "The next batch is sent with the selected approved Meta template. Consent is re-checked immediately before every delivery.",
      confirmLabel: "Send batch",
    });
    if (!confirmed) return;
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("campaign-launch", { body: { tenant_id: tenantId, campaign_id: campaignId } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true || !["running", "paused", "cancelled", "completed", "failed"].includes(String(data?.status)) || !["sent", "skipped", "failed", "remaining"].every((key) => Number.isFinite(Number(data?.[key])))) {
      setNotice(data?.error ?? error?.message ?? "Campaign launch did not return a confirmed result. Refresh campaign details before retrying.");
    } else {
      const notices: string[] = [];
      if (data.status === "paused" || data.status === "cancelled") notices.push(`Campaign is ${data.status}. ${Number(data.remaining)} recipients remain queued.`);
      if (data.quota_exhausted) notices.push("Monthly message limit reached. Remaining recipients stay queued for a later batch.");
      if (data.time_budget_reached) notices.push("This batch reached its safe time budget. Remaining recipients stay queued for the next batch.");
      if (Number(data.persistence_warnings ?? 0) > 0) notices.push(Number(data.persistence_warnings) + " accepted send(s) need a message-history or usage check. Review Alerts; do not resend.");
      notices.push("Campaign batch: " + Number(data.sent) + " accepted, " + Number(data.skipped) + " skipped, " + Number(data.failed) + " failed. " + Number(data.remaining) + " remain queued or in progress.");
      setNotice(notices.join(" "));
    }
    await loadWorkspace();
    if (selectedCampaign?.id === campaignId) {
      const nextStatus = !error && !data?.error && data?.ok === true && data?.status ? String(data.status) : selectedCampaign.status;
      const refreshed = { ...selectedCampaign, status: nextStatus };
      void openCampaign(refreshed);
    }
  }
  async function controlCampaign(campaignId: string, action: "pause" | "cancel") {
    if (!supabase) return;
    const confirmed = await confirm({
      title: action === "pause" ? "Pause this campaign?" : "Cancel this campaign?",
      description: action === "pause"
        ? "The campaign pauses after the current recipient finishes. Remaining recipients stay queued."
        : "Queued recipients are skipped and cannot be sent by continuing this campaign.",
      confirmLabel: action === "pause" ? "Pause campaign" : "Cancel campaign",
      destructive: action === "cancel",
    });
    if (!confirmed) return;
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("campaign-control", { body: { tenant_id: tenantId, campaign_id: campaignId, action } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true || !["paused", "cancelled"].includes(String(data?.status))) {
      setNotice(data?.error ?? error?.message ?? `Campaign ${action} did not return a confirmed result.`);
      return;
    }
    setNotice(`Campaign ${data.status}.`);
    await loadWorkspace();
    if (selectedCampaign?.id === campaignId) void openCampaign({ ...selectedCampaign, status: String(data.status) });
  }
  async function openCampaign(campaign: Campaign) {
    const requestId = ++campaignDetailRequestId.current;
    setSelectedCampaign(campaign);
    setCampaignCounts(null);
    setCampaignFailures([]);
    setCampaignCountsError("");
    if (!supabase || !tenantId) { setCampaignCountsLoading(false); return; }
    const client = supabase;
    const requestedTenantId = tenantId;
    setCampaignCountsLoading(true);
    const baseCount = () => client.from("campaign_recipients").select("id", { count: "exact", head: true }).eq("tenant_id", requestedTenantId).eq("campaign_id", campaign.id);
    try {
      const [total, queued, sending, sent, delivered, read, failed, unknown, skipped, failures] = await withTimeout(Promise.all([
        baseCount(),
        baseCount().eq("status", "queued"),
        baseCount().eq("status", "sending"),
        baseCount().in("status", ["accepted", "sent", "delivered", "read"]),
        baseCount().in("status", ["delivered", "read"]),
        baseCount().eq("status", "read"),
        baseCount().eq("status", "failed"),
        baseCount().eq("status", "outcome_unknown"),
        baseCount().eq("status", "skipped"),
        client.from("campaign_recipients")
          .select("id,error_code,error_detail,contacts!campaign_recipients_contact_same_tenant_fk(display_name,phone_e164)")
          .eq("tenant_id", requestedTenantId).eq("campaign_id", campaign.id).in("status", ["failed", "outcome_unknown"])
          .order("updated_at", { ascending: false }).limit(5),
      ]), "Loading campaign details");
      if (requestId !== campaignDetailRequestId.current) return;
      const queryError = [total, queued, sending, sent, delivered, read, failed, unknown, skipped, failures].find((result) => result.error)?.error;
      if (queryError) {
        // A failed count must not masquerade as "no recipients queued".
        setCampaignCountsError("Recipient counts could not be loaded: " + queryError.message);
        return;
      }
      setCampaignCounts({
        total: total.count ?? 0, queued: queued.count ?? 0, sending: sending.count ?? 0,
        sent: sent.count ?? 0, delivered: delivered.count ?? 0, read: read.count ?? 0,
        failed: failed.count ?? 0, unknown: unknown.count ?? 0, skipped: skipped.count ?? 0,
      });
      setCampaignFailures((failures.data ?? []) as CampaignFailure[]);
    } catch (cause) {
      if (requestId !== campaignDetailRequestId.current) return;
      console.error("MobiWave WA campaign detail load failed:", cause);
      setCampaignCountsError(cause instanceof Error ? cause.message : "Recipient counts could not be loaded. Close and reopen this campaign to retry.");
    } finally {
      if (requestId === campaignDetailRequestId.current) setCampaignCountsLoading(false);
    }
  }
  async function sendReply(event: FormEvent) {
    event.preventDefault();
    if (!supabase || !selectedConversation || (!replyText.trim() && !selectedFile)) return;
    if (composerMode === "note") {
      if (!replyText.trim()) return;
      setBusy(true);
      const { error } = await supabase.from("conversation_notes").insert({ tenant_id: tenantId, conversation_id: selectedConversation, author_id: user?.id, body: replyText.trim() });
      setBusy(false);
      if (error) setNotice("Could not add internal note: " + error.message);
      else { setReplyText(""); setNotice("Internal note added for your team."); }
      await loadMessages(); return;
    }
    const conversation = conversations.find((c) => c.id === selectedConversation);
    if (!conversation?.contacts?.phone_e164) { setNotice("Contact phone number not found."); return; }
    const messageText = replyText.trim();
    let mediaId = uploadedMediaId;
    let mediaToken = uploadedMediaToken;
    const mediaType = selectedFile ? mediaKind("", selectedFile.type, mediaExtension(selectedFile.name)) : "";
    setBusy(true);
    try {
      if (selectedFile && !mediaId) {
        if (selectedFile.size < 1 || selectedFile.size > 8 * 1024 * 1024) throw new Error("Choose a file between 1 byte and 8 MB.");
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !session?.access_token) throw new Error("Your session has expired. Sign in again.");
        setUploadProgress(0);
        const uploaded = await new Promise<{ media_id: string; media_token: string }>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          uploadXhrRef.current = xhr;
          xhr.open("POST", import.meta.env.VITE_SUPABASE_URL + "/functions/v1/meta-media-upload");
          xhr.setRequestHeader("Authorization", "Bearer " + session.access_token);
          xhr.setRequestHeader("apikey", import.meta.env.VITE_SUPABASE_ANON_KEY);
          xhr.timeout = 60000;
          xhr.upload.onprogress = (progressEvent) => {
            if (progressEvent.lengthComputable) setUploadProgress(Math.min(100, Math.round((progressEvent.loaded / progressEvent.total) * 100)));
          };
          xhr.onload = () => {
            uploadXhrRef.current = null;
            let result: any = {};
            try { result = JSON.parse(xhr.responseText || "{}"); } catch { /* handled below */ }
            if (xhr.status >= 200 && xhr.status < 300 && result.ok === true && typeof result.media_id === "string" && typeof result.media_token === "string") resolve({ media_id: result.media_id, media_token: result.media_token });
            else reject(new Error(result.error || "Meta did not confirm the attachment upload."));
          };
          xhr.onerror = () => { uploadXhrRef.current = null; reject(new Error("Upload connection failed. Retry the attachment upload.")); };
          xhr.ontimeout = () => { uploadXhrRef.current = null; reject(new Error("Upload timed out. Retry the attachment upload.")); };
          xhr.onabort = () => { uploadXhrRef.current = null; reject(new Error("Upload cancelled.")); };
          const form = new FormData();
          form.append("tenant_id", tenantId);
          form.append("file", selectedFile, selectedFile.name);
          xhr.send(form);
        });
        mediaId = uploaded.media_id;
        setUploadedMediaId(mediaId);
        mediaToken = uploaded.media_token;
        setUploadedMediaToken(mediaToken);
        try {
          sessionStorage.setItem("mobiwave:uploaded-media:" + tenantId + ":" + selectedConversation + ":" + selectedFile.name + ":" + selectedFile.size + ":" + selectedFile.lastModified, JSON.stringify({ media_id: mediaId, media_token: uploaded.media_token }));
        } catch { /* uploaded ID remains available in page state */ }
        setUploadProgress(100);
      }

      const fingerprintInput = selectedFile
        ? JSON.stringify([tenantId, selectedConversation, conversation.contacts.phone_e164, mediaType, mediaId, selectedFile.name, selectedFile.size, selectedFile.lastModified, messageText])
        : JSON.stringify([tenantId, selectedConversation, conversation.contacts.phone_e164, messageText]);
      const fingerprintDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprintInput)));
      const fingerprint = [...fingerprintDigest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const pendingStorageKey = "mobiwave:pending-send:" + tenantId + ":" + selectedConversation;
      let persistedKeys: Record<string, string> = {};
      try { const stored = JSON.parse(localStorage.getItem(pendingStorageKey) ?? "{}"); if (stored && typeof stored === "object" && !Array.isArray(stored)) persistedKeys = stored as Record<string, string>; } catch { persistedKeys = {}; }
      const idempotencyKey = pendingSendKey?.fingerprint === fingerprint ? pendingSendKey.key : (persistedKeys[fingerprint] ?? crypto.randomUUID());
      persistedKeys[fingerprint] = idempotencyKey;
      while (Object.keys(persistedKeys).length > 50) delete persistedKeys[Object.keys(persistedKeys)[0]];
      try { localStorage.setItem(pendingStorageKey, JSON.stringify(persistedKeys)); } catch { /* in-memory key still protects this page session */ }
      setPendingSendKey({ fingerprint, key: idempotencyKey });

      const requestBody: Record<string, unknown> = selectedFile
        ? {
            tenant_id: tenantId, to: conversation.contacts.phone_e164, type: mediaType,
            [mediaType]: { id: mediaId, token: mediaToken || undefined, ...(messageText ? { caption: messageText } : {}), ...(mediaType === "document" ? { filename: selectedFile.name } : {}) },
            idempotency_key: idempotencyKey,
          }
        : { tenant_id: tenantId, to: conversation.contacts.phone_e164, type: "text", text: messageText, idempotency_key: idempotencyKey };
      const { data, error } = await supabase.functions.invoke("meta-send", {
        headers: { "Idempotency-Key": idempotencyKey },
        body: requestBody,
      });
      let resultData: any = data;
      const failureContext = (error as { context?: unknown } | null)?.context;
      const responseStatus = failureContext instanceof Response ? failureContext.status : 0;
      if (!resultData && failureContext instanceof Response) {
        try { resultData = await failureContext.clone().json(); } catch { resultData = null; }
      }
      if (responseStatus === 429) {
        delete persistedKeys[fingerprint];
        try { localStorage.setItem(pendingStorageKey, JSON.stringify(persistedKeys)); } catch { /* server rejection is definitive */ }
        setPendingSendKey(null);
      }
      if (error || resultData?.error || resultData?.ok !== true || resultData?.status !== "accepted" || typeof resultData?.message_id !== "string" || !resultData.message_id) {
        setNotice(resultData?.error ?? error?.message ?? "Send outcome could not be confirmed. Retry this same message to check its recorded outcome.");
      } else {
        setPendingSendKey(null);
        delete persistedKeys[fingerprint];
        try { localStorage.setItem(pendingStorageKey, JSON.stringify(persistedKeys)); } catch { /* server history remains authoritative */ }
        setReplyText("");
        if (selectedFile) {
          try { sessionStorage.removeItem("mobiwave:uploaded-media:" + tenantId + ":" + selectedConversation + ":" + selectedFile.name + ":" + selectedFile.size + ":" + selectedFile.lastModified); } catch { /* session cache is optional */ }
        }
        setSelectedFile(null);
        setUploadedMediaId("");
        setUploadedMediaToken("");
        setUploadProgress(null);
        setNotice(resultData.persistence_warning
          ? "Meta accepted the message, but MobiWave could not confirm all history or usage writes. Review Alerts; do not resend. Delivery confirmation will arrive separately."
          : "Message accepted by Meta. Delivery confirmation will arrive separately.");
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Attachment could not be sent. Retry the same file.");
    } finally {
      uploadXhrRef.current = null;
      setBusy(false);
      setUploadProgress(null);
      await loadMessages();
      await loadWorkspace();
    }
  }
  async function resolveConversation(conversation: Conversation) {
    if (!supabase) return;
    const { data, error } = await supabase.functions.invoke("conversation-control", { body: { tenant_id: tenantId, conversation_id: conversation.id, action: "resolve" } });
    setNotice(error || data?.error || data?.ok !== true || data?.conversation?.status !== "resolved" ? (data?.error ?? error?.message ?? "Conversation resolution was not confirmed. Refresh the inbox and try again.") : "Conversation resolved."); await loadWorkspace();
  }
  async function assignConversation(conversation: Conversation, assignedTo: string) {
    if (!supabase) return;
    const { data, error } = await supabase.functions.invoke("conversation-control", { body: { tenant_id: tenantId, conversation_id: conversation.id, action: "assign", assigned_to: assignedTo || null } });
    if (error || data?.error || data?.ok !== true || data?.conversation?.id !== conversation.id) { setNotice(data?.error ?? error?.message ?? "Conversation assignment was not confirmed. Refresh the inbox and try again."); return; }
    setConversations((rows) => rows.map((row) => row.id === conversation.id ? { ...row, assigned_to: data.conversation.assigned_to ?? null } : row));
  }
  async function markConversationRead(conversationId: string) {
    if (!supabase || !user || !tenantId || !conversationId) return;
    const now = new Date().toISOString();
    const { error } = await supabase.from("conversation_reads").upsert({ tenant_id: tenantId, conversation_id: conversationId, user_id: user.id, last_read_at: now }, { onConflict: "tenant_id,conversation_id,user_id" });
    if (error) { setNotice("Could not update unread status: " + error.message); return; }
    setConversations((rows) => rows.map((row) => row.id === conversationId ? { ...row, unread: false } : row));
    void loadOverviewMetrics();
  }
  async function copyIntegrationValue(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setNotice(label + " copied."); }
    catch { setNotice("Clipboard unavailable. Select and copy the value manually."); }
  }
  async function generateMetaWebhookToken() {
    if (!supabase || !tenantId) return;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const raw = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("meta-webhook-config", { body: { tenant_id: tenantId, verification_token: raw } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true) { setNotice(data?.error ?? error?.message ?? "Meta webhook verification token was not saved. Try again."); return; }
    setMetaWebhookToken(raw);
    setMetaStatus((current: any) => current ? { ...current, webhook_verified_at: null, webhook_verification_source: null } : current);
    setNotice("New verification token saved. The previous callback verification has been reset; paste this token into Meta and verify the callback again.");
  }
  async function saveMeta(event: FormEvent) {
    event.preventDefault(); if (!supabase) return; setBusy(true);
    const { data, error } = await supabase.functions.invoke("meta-config", { body: { tenant_id: tenantId, phone_number_id: metaPhoneId.trim(), waba_id: metaWabaId.trim(), waba_timezone: metaWabaTimezone.trim(), access_token: metaToken.trim(), app_secret: metaAppSecret.trim() } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true) setNotice(data?.error ?? error?.message ?? "Meta credentials were not confirmed as saved. Try again.");
    else { setMetaToken(""); setMetaAppSecret(""); setMetaAppSecretSaved(true); setMetaTokenSaved(true); setNotice("Client Meta credentials encrypted and saved. Verify the connection next."); await loadWorkspace(); }
  }
  async function verifyMeta() {
    if (!supabase || !tenantId) return;
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("meta-verify", { body: { tenant_id: tenantId } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true || data?.verified !== true || data?.enabled !== true) {
      setNotice(data?.error ?? error?.message ?? "Meta did not confirm an enabled connection. Check the credentials and try again.");
    } else {
      setNotice("Meta connection verified and messaging enabled.");
    }
    await loadWorkspace();
  }
  async function syncTemplates() {
    if (!supabase || !tenantId) return;
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("meta-sync-templates", { body: { tenant_id: tenantId } });
    setBusy(false);
    if (error || data?.error || !Number.isFinite(Number(data?.synced))) {
      setNotice(data?.error ?? error?.message ?? "Template sync did not return a confirmed result. Check the Meta connection and try again.");
    } else {
      setNotice("Templates synced successfully: " + Number(data.synced) + " template(s).");
    }
    await loadWorkspace();
  }
  async function createWebhook(event: FormEvent) {
    event.preventDefault(); if (!supabase) return; setBusy(true); setNewWebhookSecret("");
    const { data, error } = await supabase.functions.invoke("manage-webhook", { body: { tenant_id: tenantId, action: "create", name: webhookName.trim(), endpoint_url: webhookUrl.trim(), events: webhookEvents } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true || !data?.signing_secret || !data?.webhook?.id) setNotice(data?.error ?? error?.message ?? "Webhook creation was not confirmed. Check the webhook list before retrying.");
    else { setNewWebhookSecret(data.signing_secret); setWebhookUrl(""); setWebhookName("Support event receiver"); setNotice("Webhook created. Copy the signing secret now."); await loadWorkspace(); }
  }
  async function manageWebhook(webhook: TenantWebhook, action: "enable" | "disable" | "delete") {
    if (!supabase) return;
    if (action === "delete") {
      const deletionConfirmed = await confirm({
        title: "Delete this webhook?",
        description: "The subscription and its delivery history are removed. Events will no longer be delivered to this endpoint.",
        confirmLabel: "Delete webhook",
        destructive: true,
      });
      if (!deletionConfirmed) return;
    }
    const { data, error } = await supabase.functions.invoke("manage-webhook", { body: { tenant_id: tenantId, action, webhook_id: webhook.id } });
    const confirmed = action === "delete" ? data?.deleted === true : data?.enabled === (action === "enable");
    setNotice(error || data?.error || data?.ok !== true || !confirmed ? (data?.error ?? error?.message ?? "Webhook change was not confirmed. Refresh the list before retrying.") : action === "delete" ? "Webhook deleted." : "Webhook updated.");
    await loadWorkspace();
  }
  async function testWebhook(hook: TenantWebhook) {
    if (!supabase) return;
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("manage-webhook", { body: { tenant_id: tenantId, action: "test", webhook_id: hook.id } });
    setBusy(false);
    setNotice(error || data?.error || data?.ok !== true || !data?.delivery_id ? (data?.error ?? error?.message ?? "Webhook test did not return a confirmed delivery result.") : data?.message ?? "Webhook test delivered successfully.");
    await loadWorkspace();
  }
  async function retryWebhookDelivery(delivery: WebhookDelivery) {
    if (!supabase) return;
    const confirmed = await confirm({
      title: "Retry this delivery?",
      description: "The event is queued and delivered again. If the endpoint already processed it, the receiver must deduplicate on X-MobiWave-Delivery.",
      confirmLabel: "Retry delivery",
    });
    if (!confirmed) return;
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("manage-webhook", { body: { tenant_id: tenantId, action: "retry", delivery_id: delivery.id } });
    setBusy(false);
    setNotice(error || data?.error || data?.ok !== true || !data?.delivery_id ? (data?.error ?? error?.message ?? "Webhook retry did not return a confirmed delivery result.") : data?.message ?? "Webhook delivery retry completed successfully.");
    await loadWorkspace();
  }
  async function copyWebhookSecret() {
    try { await navigator.clipboard.writeText(newWebhookSecret); setNotice("Webhook signing secret copied."); }
    catch { setNotice("Clipboard unavailable. Select and copy the signing secret manually."); }
  }
  async function createApiKey(event: FormEvent) {
    event.preventDefault(); if (!supabase) return; setBusy(true); setNewApiKey("");
    const { data, error } = await supabase.functions.invoke("create-api-key", { body: { tenant_id: tenantId, name: apiKeyName.trim(), scopes: apiKeyScopes } });
    setBusy(false);
    if (error || data?.error || data?.ok !== true || typeof data?.api_key !== "string" || !data.api_key) setNotice(data?.error ?? error?.message ?? "API key creation was not confirmed. Check the key list before retrying.");
    else { setNewApiKey(data.api_key); setNewApiKeyClientId(data.key?.client_id ?? ""); setApiKeyName("Production integration"); setNotice("API key created. Copy it now; the secret will not be shown again."); await loadWorkspace(); }
  }
  async function revokeApiKey(key: ApiKey) {
    if (!supabase) return;
    const confirmed = await confirm({
      title: `Revoke “${key.name}”?`,
      description: "Requests using this key stop working immediately. The key cannot be restored.",
      confirmLabel: "Revoke key",
      destructive: true,
    });
    if (!confirmed) return;
    const { data, error } = await supabase.from("tenant_api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", key.id).eq("tenant_id", tenantId).select("id").maybeSingle();
    setNotice(error ? error.message : data ? "API key revoked." : "API key was not found in this workspace; no changes were made."); await loadWorkspace();
  }
  async function copyApiKey() {
    if (!newApiKey) return;
    try { await navigator.clipboard.writeText(newApiKey); setNotice("API key copied to clipboard."); }
    catch { setNotice("Copy is unavailable. Select and copy the displayed key manually."); }
  }
  async function saveProfile(event: FormEvent) {
    event.preventDefault(); if (!supabase) return;
    setBusy(true);
    const updates: { data?: Record<string, unknown>; password?: string } = { data: { full_name: profileName.trim() } };
    if (newPassword.trim()) updates.password = newPassword;
    const { error } = await supabase.auth.updateUser(updates);
    setBusy(false);
    if (error) { setNotice("Could not update profile: " + error.message); return; }
    setNewPassword(""); setNotice("Profile updated successfully.");
    const { data } = await supabase.auth.getUser(); if (data.user) setUser(data.user);
  }
  async function signOut() {
    if (!supabase) return;
    const signedOutUserId = user?.id;
    const { error } = await supabase.auth.signOut();
    if (error) { setNotice("Could not sign out: " + error.message); return; }
    if (signedOutUserId) await clearUserMediaCache(signedOutUserId);
    clearWorkspaceUiState();
    setTenants([]);
    setTenantId("");
    setPlatformRole(null);
    setTenantLoading(false);
  }
  const filteredContacts = contactGroupFilter === "all" ? contacts : contacts.filter((contact) => (contactGroupMembers[contact.id] ?? []).includes(contactGroupFilter));
  // The overview RPC returns the tenant-wide unread total; the loaded conversation array is only a paginated window.
  const unreadCount = overviewMetrics?.conversations.unread ?? conversations.filter((conversation) => conversation.unread).length;
  const unreadCountIsTotal = Boolean(overviewMetrics);
  const orderedNotifications = [...notifications.filter((item) => !item.read_at), ...notifications.filter((item) => item.read_at)]
    .sort((a, b) => Number(Boolean(a.read_at)) - Number(Boolean(b.read_at)) || new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const visibleNotifications = orderedNotifications.slice(0, 4);
  const pageConsent = contacts.reduce<Record<string, number>>((counts, contact) => {
    counts[contact.consent_status] = (counts[contact.consent_status] ?? 0) + 1;
    return counts;
  }, {});
  const filteredConversations = useMemo(() => conversations.filter((conversation) => {
    const matchesStatus = conversationStatusFilter === "all" || (conversationStatusFilter === "unread" ? Boolean(conversation.unread) : conversation.status === conversationStatusFilter);
    const matchesAssignee =
      conversationAssigneeFilter === "all" ||
      (conversationAssigneeFilter === "mine"
        ? conversation.assigned_to === user?.id
        : conversationAssigneeFilter === "unassigned"
          ? !conversation.assigned_to
          : conversation.assigned_to === conversationAssigneeFilter);
    const haystack = `${conversation.contacts?.display_name ?? ""} ${conversation.contacts?.phone_e164 ?? ""}`.toLowerCase();
    return matchesStatus && matchesAssignee && haystack.includes(debouncedConversationSearch.toLowerCase());
  }), [conversations, conversationStatusFilter, conversationAssigneeFilter, debouncedConversationSearch, user?.id]);
  const approvedTemplates = templates.filter((t) => t.meta_status === "approved");
  const selectedTemplate = templates.find((template) => template.id === campaignTemplate);
  const selectedTemplateParts = getTemplateParts(selectedTemplate);
  const unsupportedMediaHeader = Boolean(selectedTemplate?.components?.some((component) => String(component?.type).toLowerCase() === "header" && component?.format && String(component.format).toUpperCase() !== "TEXT"));
  // Public routes are available without authentication; account access starts at /login.
  if (pathname === "/pricing") return <Suspense fallback={<div className="auth-screen" role="status">Loading pricing…</div>}><PricingPage /></Suspense>;
  if (pathname === "/") return <Suspense fallback={<div className="auth-screen" role="status">Loading MobiWave WA…</div>}><LandingPage /></Suspense>;
  const knownRoute = pathname === "/login"
    || pathname === "/dashboard"
    || (pathname.startsWith("/dashboard/") && routedView !== null)
    || pathname === "/admin"
    || pathname.startsWith("/admin/");
  if (!knownRoute) return <ErrorPage kind="not-found" />;
  if (!isSupabaseConfigured) return <div className="auth-screen"><div className="auth-card"><Brand/><h1 className="mt-6 text-[24px] font-extrabold text-text">Connect your account</h1><p className="mt-2 text-sm leading-relaxed text-text-muted">Configure the Supabase URL and publishable/anon key in <code className="rounded-md bg-raised px-1.5 py-0.5 text-[13px] text-text">.env.local</code> before running the dashboard.</p><pre className="mt-4 overflow-x-auto rounded-xl bg-midnight-950 p-4 text-[12.5px] leading-relaxed text-brand-200">{`VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-publishable-key`}</pre><a className="btn btn-primary mt-5" href="https://github.com/malingib/Mobiwave-WA/blob/main/docs/environment-and-deployment.md">Deployment guide <ArrowUpRight size={14} /></a></div></div>;
  if (authLoading) return <div className="auth-screen" role="status"><LoaderCircle className="spin text-brand-400" size={26} /><span className="text-sm text-text-muted">Loading secure session…</span></div>;
  if (!session || !user) {
    if (window.location.pathname !== "/login") return <Suspense fallback={<div className="auth-screen" role="status">Loading MobiWave WA…</div>}><LandingPage /></Suspense>;
    return <div className="auth-page">
      <a className="auth-back-home" href="/" aria-label="Back to MobiWave WA home"><ArrowLeft size={15}/> Back to website</a>
      <div className="auth-layout">
        <section className="auth-story">
          <a className="auth-story-brand" href="/" aria-label="MobiWave WA home"><img src="/branding/mobiwave-wa-lockup.svg" alt="MobiWave WA" /></a>
          <div className="auth-story-content">
            <h1>Better conversations.<br/><em>Stronger relationships.</em></h1>
            <p>Manage customer conversations from one official WhatsApp number, organize contacts and send approved-template campaigns.</p>
          </div>
          <div className="auth-story-footer"><ShieldCheck size={15}/> Official Meta Cloud API connectivity <span>·</span> Built by MobiWave Innovations Ltd</div>
        </section>
        <section className="auth-form-side">
          <form className="auth-form-card" onSubmit={forgotMode ? sendPasswordReset : authMode === "signup" ? signupStep === 0 ? continueSignupPersonal : signupStep === 1 ? sendSignupOtp : signupStep === 2 ? verifySignupOtp : createSignupAccount : signIn}>
            <div className="auth-mobile-brand"><Brand /></div>
            <h2>{forgotMode ? "Reset your password" : authMode === "signin" ? "Welcome back" : signupStep === 4 ? "Confirm your email" : signupStep === 2 ? "Verify your phone" : signupStep === 3 ? "Phone verified" : signupStep === 1 ? "Company details" : "Create your account"}</h2>
            <p className="auth-form-description">{forgotMode ? "Enter the email address linked to your account and we’ll send a password-reset link if it exists." : authMode === "signin" ? "Pick up where your team left off." : signupStep === 4 ? "Your phone is verified. Use the confirmation link sent to your work email, then sign in to finish workspace setup." : signupStep === 2 ? "Enter the six-digit code sent to your mobile number. It expires in five minutes." : signupStep === 3 ? "Your phone number is verified. Create your account to continue." : signupStep === 1 ? "Add your organisation and workspace details." : "Start with your personal details and work email."}
            </p>
            {(authMode === "signin" || forgotMode || (authMode === "signup" && signupStep === 0)) && <>
              <label htmlFor="auth-email">Work email</label>
              <div className="auth-input-wrap"><Mail size={17}/><input id="auth-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required placeholder="you@company.co.ke" /></div>
            </>}
            {!forgotMode && authMode === "signin" && <>
              <div className="auth-password-label"><label htmlFor="auth-password">Password</label><button type="button" className="auth-text-link" onClick={() => { setForgotMode(true); resetAuthChallenge(); setNotice(""); }}>Forgot password?</button></div>
              <div className="auth-input-wrap"><LockKeyhole size={17}/><input id="auth-password" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required placeholder="Enter your password" /><button type="button" className="auth-password-toggle" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div>
            </>}
            {!forgotMode && authMode === "signup" && signupStep === 0 && <>
              <label htmlFor="signup-full-name">Full name</label>
              <div className="auth-input-wrap"><input id="signup-full-name" value={signupFullName} onChange={(e) => setSignupFullName(e.target.value)} autoComplete="name" maxLength={120} required placeholder="Your full name" /></div>
              <label htmlFor="signup-phone">Mobile number</label>
              <div className="auth-input-wrap"><input id="signup-phone" type="tel" value={signupPhone} onChange={(e) => setSignupPhone(e.target.value)} autoComplete="tel" maxLength={16} required placeholder="+2547XXXXXXXX" /></div>
            </>}
            {!forgotMode && authMode === "signup" && signupStep === 1 && <>
              <label htmlFor="signup-company">Company / organisation</label>
              <div className="auth-input-wrap"><input id="signup-company" value={signupCompanyName} onChange={(e) => setSignupCompanyName(e.target.value)} maxLength={160} required placeholder="Organisation name" /></div>
              <label htmlFor="signup-business-type">Business type</label>
              <div className="auth-input-wrap"><select id="signup-business-type" value={signupBusinessType} onChange={(e) => setSignupBusinessType(e.target.value)}><option value="business">Business</option><option value="nonprofit">Non-profit</option><option value="government">Government</option><option value="education">Education</option><option value="other">Other</option></select></div>
              <label htmlFor="signup-country">Country</label>
              <div className="auth-input-wrap"><select id="signup-country" value={signupCountryCode} onChange={(e) => setSignupCountryCode(e.target.value)}><option value="KE">Kenya</option><option value="UG">Uganda</option><option value="TZ">Tanzania</option><option value="RW">Rwanda</option><option value="ET">Ethiopia</option><option value="NG">Nigeria</option><option value="ZA">South Africa</option><option value="GB">United Kingdom</option><option value="US">United States</option><option value="ZZ">Other</option></select></div>
              <label htmlFor="signup-website">Website <span className="text-muted">(optional)</span></label>
              <div className="auth-input-wrap"><input id="signup-website" type="url" value={signupWebsite} onChange={(e) => setSignupWebsite(e.target.value)} maxLength={2048} placeholder="https://example.com" /></div>
              <label htmlFor="signup-workspace">Workspace name</label>
              <div className="auth-input-wrap"><input id="signup-workspace" value={signupWorkspaceName} onChange={(e) => { const value = e.target.value; setSignupWorkspaceName(value); setSignupWorkspaceSlug(value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64)); }} maxLength={80} required placeholder="Your workspace" /></div>
              <label htmlFor="signup-workspace-slug">Workspace URL</label>
              <div className="auth-input-wrap"><input id="signup-workspace-slug" value={signupWorkspaceSlug} onBlur={() => void checkWorkspaceSlug()} onChange={(e) => { setSignupWorkspaceSlug(e.target.value.toLowerCase()); setWorkspaceSlugStatus("idle"); }} maxLength={64} required placeholder="your-workspace" /></div>
              {workspaceSlugStatus !== "idle" && <div className="auth-feedback" role="status">{workspaceSlugStatus === "checking" ? "Checking workspace URL…" : workspaceSlugStatus === "available" ? "Workspace URL is available." : workspaceSlugStatus === "taken" ? "This workspace URL is already in use. Choose another." : "Could not check availability. Try again."}</div>}
              <label className="auth-terms-row"><input type="checkbox" checked={signupTermsAccepted} onChange={(e) => setSignupTermsAccepted(e.target.checked)} /> <span>I agree to the <a href="https://mobiwave.co.ke/terms" target="_blank" rel="noreferrer">Terms of Service</a> and <a href="https://mobiwave.co.ke/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>.</span></label>
            </>}
            {!forgotMode && authMode === "signup" && signupStep === 2 && <>
              <p className="auth-form-description">Code sent to <strong>{signupPhone}</strong></p>
              <label htmlFor="signup-otp">Six-digit verification code</label>
              <div className="auth-input-wrap"><input id="signup-otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={signupCode} onChange={(e) => setSignupCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))} required placeholder="000000" /></div>
              <button type="button" className="auth-text-link" onClick={() => void sendSignupOtp()} disabled={busy}>Resend code (60-second cooldown)</button>
            </>}
            {!forgotMode && authMode === "signup" && signupStep === 3 && <div className="auth-feedback" role="status">Phone verified. Your workspace will only be provisioned after email confirmation.</div>}
            {!forgotMode && authMode === "signup" && signupStep === 4 && <div className="auth-feedback" role="status">Check your inbox and spam folder for the confirmation email. Your workspace has not been provisioned yet.</div>}
            {TURNSTILE_SITE_KEY && (authMode === "signin" || forgotMode || (authMode === "signup" && signupStep > 0 && signupStep < 4)) && <TurnstileWidget key={captchaResetKey} siteKey={TURNSTILE_SITE_KEY} resetKey={captchaResetKey} onVerify={setCaptchaToken} onExpire={() => setCaptchaToken("")} onError={() => { setCaptchaToken(""); setNotice("Bot-protection verification could not load. Refresh the page and try again."); }} />}
            {signupStep !== 4 && <button className="auth-submit" disabled={busy || Boolean(TURNSTILE_SITE_KEY && (authMode === "signin" || forgotMode || (authMode === "signup" && signupStep > 0 && signupStep < 4)) && !captchaToken) || (authMode === "signup" && signupStep > 0 && signupStep < 4 && !TURNSTILE_SITE_KEY) || (authMode === "signup" && signupStep === 3 && !signupPhoneVerified)}>{busy ? "Please wait…" : forgotMode ? "Send reset link" : authMode === "signin" ? "Sign in securely" : signupStep === 0 ? "Continue" : signupStep === 1 ? "Send phone verification code" : signupStep === 2 ? "Verify phone" : "Create account"} <ArrowUpRight size={16}/></button>}
            {notice && <div className="auth-feedback" role="status">{notice}</div>}
            {forgotMode ? <button type="button" className="auth-mode-switch" onClick={() => { setForgotMode(false); resetAuthChallenge(); setNotice(""); }}> <ArrowLeft size={14}/> Back to sign in</button> : <div className="auth-mode-prompt"><span>{authMode === "signin" ? "New to MobiWave WA?" : "Already have an account?"}</span><button type="button" className="auth-text-link" onClick={() => { setAuthMode(authMode === "signin" ? "signup" : "signin"); setSignupStep(0); setSignupPhoneVerified(false); resetAuthChallenge(); setNotice(""); setForgotMode(false); }}>{authMode === "signin" ? "Create an account" : "Sign in instead"}</button></div>}
          </form>
          <div className="auth-form-legal"><a href="/">MobiWave WA</a><span>·</span><a href="https://mobiwave.co.ke/">MobiWave Innovations</a><span>·</span><span>© 2026</span></div>
        </section>
      </div>
    </div>;
  }
  if ((forcePasswordSetup || user?.user_metadata?.signup_pending === true) && user) return <div className="auth-screen"><form className="auth-card" onSubmit={finishPendingSignup}><Brand /><h1>Secure your account</h1><p>Confirm your email is verified. Choose a private password to finish setting up your MobiWave WA workspace.</p><div className="field"><label htmlFor="signup-new-password">New password</label><div className="auth-input-wrap"><input id="signup-new-password" type={showNewPassword ? "text" : "password"} value={newPassword} onChange={(e) => { setNewPassword(e.target.value); setPendingPasswordUpdated(false); }} minLength={12} maxLength={128} autoComplete="new-password" required placeholder="At least 12 characters" /><button type="button" className="auth-password-toggle" onClick={() => setShowNewPassword((value) => !value)} aria-label={showNewPassword ? "Hide new password" : "Show new password"}>{showNewPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div></div><div className="field"><label htmlFor="signup-confirm-password">Confirm password</label><div className="auth-input-wrap"><input id="signup-confirm-password" type={showConfirmSignupPassword ? "text" : "password"} value={confirmSignupPassword} onChange={(e) => setConfirmSignupPassword(e.target.value)} minLength={12} maxLength={128} autoComplete="new-password" required placeholder="Re-enter your password" /><button type="button" className="auth-password-toggle" onClick={() => setShowConfirmSignupPassword((value) => !value)} aria-label={showConfirmSignupPassword ? "Hide confirmation password" : "Show confirmation password"}>{showConfirmSignupPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div></div>{notice && <div className="inline-notice" role="alert" aria-live="assertive">{notice}</div>}<button className="primary-button full" disabled={busy}>{busy ? (pendingPasswordUpdated ? "Finishing setup…" : "Securing account…") : pendingPasswordUpdated ? "Finish workspace setup" : "Set password and finish setup"}</button></form></div>;
  if (tenantLoading) return <div className="auth-screen" role="status"><LoaderCircle className="spin" /><span>Loading your inbox…</span></div>;
  const isPlatformRoute = pathname === "/admin" || pathname.startsWith("/admin/");
  if (isPlatformRoute && !platformRole) return <ErrorPage kind="forbidden" />;
  if (platformRole && (isPlatformRoute || !tenants.length)) return <Suspense fallback={<div className="auth-screen" role="status">Loading platform console…</div>}><PlatformConsole
    user={user}
    role={platformRole}
    hasClientWorkspace={tenants.length > 0}
    clientWorkspaceHref={tenants[0] ? `/dashboard?tenant=${tenants[0].id}` : undefined}
    onSignOut={() => void signOut()}
  /></Suspense>;
  if (tenantError) return <div className="auth-screen"><div className="auth-card"><Brand /><h1>Could not load your account</h1><p>We couldn’t verify your business access. Your account setup has not been changed.</p><div className="inline-notice" role="alert">{tenantError}</div><button type="button" className="primary-button full" onClick={() => void loadTenants()}>Try again</button><button type="button" className="auth-switch" onClick={() => void signOut()}>Sign out</button></div></div>;
  if (!tenants.length) return <div className="auth-screen"><form className="auth-card" onSubmit={createWorkspace}><Brand /><div className="text-[11px] font-bold uppercase tracking-[0.14em] text-brand-600">First-time setup</div><h1>Set up your business</h1><p>Create your business account to keep contacts, WhatsApp connection, campaigns and team access separate.</p><label htmlFor="workspace-name">Business name</label><input id="workspace-name" value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} required minLength={2} maxLength={160} placeholder="e.g. MobiWave Demo" /><button className="primary-button full" disabled={busy}>{busy ? "Setting up…" : "Set up business"}</button>{notice && <div className="inline-notice" role="status">{notice}</div>}<button type="button" className="auth-switch" onClick={signOut}>Sign out</button></form></div>;
  return <div className="app-shell">
    {mobileNavOpen && <button type="button" className="fixed inset-0 z-30 bg-[color:var(--color-midnight-950)]/35 backdrop-blur-sm lg:hidden" aria-label="Close navigation menu" onClick={() => setMobileNavOpen(false)} />}
    <aside
      id="primary-navigation"
      ref={(node) => { navRef.current = node; if (node) node.inert = !desktopNav && !mobileNavOpen; }}
      className={[
        "workspace-sidebar fixed inset-y-0 left-0 z-40 flex h-dvh w-[250px] shrink-0 flex-col border-r border-hairline bg-surface transition-[width,transform] duration-200 ease-out lg:sticky lg:top-0 lg:h-screen lg:translate-x-0",
        desktopNavCollapsed ? "lg:w-[76px] lg:basis-[76px] sidebar-collapsed" : "",
        mobileNavOpen ? "translate-x-0 shadow-raised" : "-translate-x-full",
      ].filter(Boolean).join(" ")}
    >
      <div className="sidebar-brand-row flex items-center justify-between gap-2 px-5 pb-3 pt-5">
        <img src="/branding/mobiwave-wa-symbol.svg" alt="MobiWave WA" className="sidebar-compact-mark" />
        <div className="sidebar-full-brand"><Brand /></div>
        <button type="button" className="icon-btn sidebar-collapse-toggle hidden lg:inline-flex" aria-label={desktopNavCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-pressed={desktopNavCollapsed} title={desktopNavCollapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setDesktopNavCollapsed((collapsed) => !collapsed)}>
          {desktopNavCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </button>
        <button type="button" className="icon-btn lg:hidden" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)}>
          <X size={17} />
        </button>
      </div>

      <div className="px-4 py-2">
        {tenants.length > 1 ? (
          <div className="relative flex items-center gap-2 rounded-lg border border-hairline bg-raised p-2">
            <div className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-brand-600 text-[11px] font-bold text-white">
              {activeTenant?.name.slice(0, 2).toUpperCase() ?? "MW"}
            </div>
            <select
              className="h-9 w-full min-w-0 appearance-none rounded-lg border border-hairline-strong bg-surface px-2 pr-7 text-[12.5px] font-medium text-text"
              value={tenantId}
              onChange={(e) => { setTenantId(e.target.value); setSelectedConversation(""); }}
              aria-label="Switch business account"
            >
              {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <ChevronDown size={14} className="pointer-events-none absolute right-4 text-text-faint" />
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-lg border border-hairline bg-raised p-2">
            <div className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-brand-600 text-[11px] font-bold text-white">
              {activeTenant?.name.slice(0, 2).toUpperCase() ?? "MW"}
            </div>
            <div className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-semibold text-text">{activeTenant?.name ?? "MobiWave WA"}</span>
              <span className="block text-[10.5px] text-text-faint">Business account</span>
            </div>
            <span className="flex-none rounded bg-brand-50 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.08em] text-brand-700">{activeTenant?.role ?? "Member"}</span>
          </div>
        )}
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" aria-label="Workspace navigation">
        {navigation.map(({ section, items }) => (
          <div key={section} className="nav-section">
            <div className="nav-heading">{section}</div>
            {items.map((item) => {
              const feature = viewTierFeature[item.label];
              const available = !feature || tierFeatureAvailable(feature);
              return <button
                key={item.label}
                type="button"
                className={(view === item.label ? "nav-item active mt-0.5" : "nav-item mt-0.5") + (available ? "" : " is-unavailable")}
                aria-label={item.label}
                aria-current={view === item.label ? "page" : undefined}
                aria-disabled={!available}
                title={!available ? (tenantPlanError ? "Plan access could not be verified. Refresh the dashboard to retry." : `${item.label} is not included in this active tier`) : desktopNavCollapsed ? item.label : undefined}
                onClick={() => {
                  if (!available) { setNotice(tenantPlanError ? "We could not verify this workspace’s subscription access. Refresh the dashboard and try again." : `${item.label} is not included in this workspace’s active tier.`); return; }
                  goTo(item.label);
                }}
              >
                <item.icon size={18} />
                <span>{item.label}</span>
                {item.label === "Inbox" && unreadCount > 0 && (
                  <span className="nav-count" aria-label={unreadCount + (unreadCountIsTotal ? " unread conversations in workspace" : " unread conversations loaded")} title={unreadCount + (unreadCountIsTotal ? " unread conversations in workspace" : " unread conversations in loaded list")}>{unreadCount > 99 ? "99+" : unreadCount}</span>
                )}
                {!available && <LockKeyhole className="ml-auto" size={13} aria-label={tenantPlanError ? "Plan verification unavailable" : "Not included in tier"} />}
              </button>;
            })}
          </div>
        ))}
      </nav>

      <div className="border-t border-hairline px-4 py-3">
        {platformRole && <a href="/admin" className="platform-console-link">
          <ShieldCheck size={16} className="flex-none" />
          <span className="min-w-0 flex-1"><strong>Platform console</strong><small>Service operator view</small></span>
          <ArrowUpRight size={14} className="flex-none" />
        </a>}
        {!tenantPlanLoading && tenantPlan?.tier && !/enterprise/i.test(tenantPlan.tier.name) && (
          <a
            href="/pricing"
            className="mb-2 flex items-center justify-between rounded-md px-2 py-2 text-xs font-semibold text-brand-700 transition-colors hover:bg-raised"
          >
            Compare plans <ArrowUpRight size={14} />
          </a>
        )}
        <div className="flex items-center gap-2.5 rounded-lg border border-hairline bg-raised p-2">
          <div className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-brand-600 text-[12px] font-bold text-white">
            {user.email?.slice(0, 1).toUpperCase() ?? "U"}
          </div>
          <div className="min-w-0 flex-1">
            <strong className="block truncate text-[11.5px] font-semibold text-text">{user.email}</strong>
            <span className="block text-[10.5px] capitalize text-text-muted">{activeTenant?.role ?? "Member"}</span>
          </div>
          <button type="button" className="icon-btn" onClick={() => void signOut()} aria-label="Sign out"><LogOut size={16} /></button>
        </div>
      </div>
    </aside>

    <main className="main">
      <header className="topbar">
        <button
          type="button"
          className="icon-btn lg:hidden"
          aria-label={mobileNavOpen ? "Close navigation" : "Open navigation"}
          aria-controls="primary-navigation"
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen((open) => !open)}
        >
          <Menu size={19} />
        </button>
        {view !== "Contacts" && (
          <div className="topbar-search">
            <Search size={15}/>
            <input
              aria-label="Search contacts"
              value={contactSearch}
              onChange={(e) => { setContactSearch(e.target.value); setContactPage(0); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); goTo("Contacts"); } }}
              title="Type a contact name or phone, then press Enter to open Contacts"
              placeholder="Search contacts…"
            />
          </div>
        )}
        <div className="top-actions">
          {metaStatus && !(metaStatus.enabled && metaStatus.verified) && (
            <button type="button" className="topbar-connection-warning" aria-label="WhatsApp connection needs attention" title="Open WhatsApp integration settings" onClick={() => goTo("Integrations")}>
              <AlertCircle size={14} />
              <span>{metaStatus.verified ? "Reconnect WhatsApp" : "Connect WhatsApp"}</span>
            </button>
          )}
          <div className="relative">
            <button 
              type="button" 
              className="icon-btn relative" 
              aria-label={"Notifications" + (notificationUnread > 0 ? ", " + notificationUnread + " unread" : "")}
              aria-expanded={alertsDropdownOpen}
              aria-controls="workspace-notification-dropdown"
              onClick={() => { const opening = !alertsDropdownOpen; setAlertsDropdownOpen(opening); if (opening) void loadNotifications(); }}
            >
              <Bell size={17} />
              {notificationUnread > 0 && (
                <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white" aria-hidden="true">
                  {notificationUnread > 99 ? "99+" : notificationUnread}
                </span>
              )}
            </button>
            
            {alertsDropdownOpen && (
              <div className="alerts-dropdown" id="workspace-notification-dropdown" aria-label="Workspace notifications">
                <div className="alerts-dropdown-header">
                  <div>
                    <div className="alerts-dropdown-title"><Bell size={14} /><span>Notifications</span></div>
                    <p className="alerts-dropdown-subtitle">{notificationUnread > 0 ? notificationUnread + " unread" : "Recent workspace activity"}</p>
                  </div>
                  <button type="button" className="alerts-refresh" onClick={() => void loadNotifications()} disabled={notificationLoading} aria-label="Refresh notifications" title="Refresh notifications">
                    <RefreshCw size={14} className={notificationLoading ? "spin" : ""} />
                  </button>
                </div>
                <div className="alerts-dropdown-content" aria-live="polite" aria-busy={notificationLoading}>
                  {notificationLoading && notifications.length === 0 ? (
                    <div className="alerts-dropdown-state" role="status"><LoaderCircle size={17} className="spin" /> Loading notifications…</div>
                  ) : notificationError ? (
                    <div className="alerts-dropdown-state alerts-dropdown-error" role="alert">
                      <AlertCircle size={17} /><span>{notificationError}</span>
                      <button type="button" onClick={() => void loadNotifications()}>Retry</button>
                    </div>
                  ) : visibleNotifications.length > 0 ? (
                    <div className="alerts-section">
                      <div className="alerts-section-title">{notificationUnread > 0 ? "Latest activity" : "Recent notifications"}</div>
                      {visibleNotifications.map((notification) => (
                        notification.read_at ? (
                          <div key={notification.id} className="alert-item read">
                            <div className="alert-item-heading">
                              <span className="alert-text">{notification.title}</span>
                              <time className="alert-time" dateTime={notification.created_at}>{new Date(notification.created_at).toLocaleDateString()}</time>
                            </div>
                            <p className="alert-body">{notification.body}</p>
                          </div>
                        ) : (
                          <button key={notification.id} type="button" className="alert-item unread"
                            onClick={() => void markNotificationRead(notification.id)}
                            aria-label={"Mark notification read: " + notification.title}>
                            <span className="alert-item-heading">
                              <span className="alert-text">{notification.title}</span>
                              <time className="alert-time" dateTime={notification.created_at}>{new Date(notification.created_at).toLocaleDateString()}</time>
                            </span>
                            <span className="alert-body">{notification.body}</span>
                            <span className="alert-mark-read">Mark read</span>
                          </button>
                        )
                      ))}
                    </div>
                  ) : (
                    <div className="alerts-dropdown-state">
                      <Check size={18} /><strong>No notifications yet</strong>
                      <span>Billing updates and important WhatsApp activity will appear here.</span>
                    </div>
                  )}
                </div>
                <div className="alerts-dropdown-footer">
                  <button type="button" className="alerts-dropdown-action" onClick={() => void markAllNotificationsRead()} disabled={notificationUnread === 0 || notificationLoading}>
                    <Check size={14} /> Mark all read
                  </button>
                  <button type="button" className="alerts-dropdown-action" onClick={handleViewAllAlerts}>View all</button>
                </div>
              </div>
            )}
          </div>
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={() => void loadWorkspace()}>
            <RefreshCw size={17} className={loading ? "spin" : ""} />
          </button>
          <button type="button" className="topbar-profile" aria-label="Open profile" onClick={() => goTo("Profile")}>
            <span className="topbar-profile-copy">
              <strong>{user.email?.split("@")[0] ?? "Account"}</strong>
              <small className="capitalize">{activeTenant?.role ?? "Member"}</small>
            </span>
            <span className="mini-avatar">{user.email?.slice(0, 1).toUpperCase()}</span>
          </button>
        </div>
      </header>
      <div className="page-crumbs" aria-label="Breadcrumb">
        <span>{activeTenant?.name ?? "Workspace"}</span>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{view}</span>
      </div>

      {view === "Overview" && <section className="content"><Suspense fallback={<div className="panel" role="status">Loading overview…</div>}>
        <Overview
          key={tenantId}
          conversations={conversations}
          dailyMessages={dailyMessages}
          metrics={overviewMetrics}
          metricsError={overviewMetricsError}
          metricsLoading={overviewMetricsLoading}
          metaStatus={metaStatus}
          tenantId={tenantId}
          onNavigate={(next) => goTo(next as View)}
          onOpenConversation={(conversationId) => { setSelectedConversation(conversationId); goTo("Inbox"); }}
        />
      </Suspense></section>}
      {view === "Contacts" && <section className="content"><PageHeading eyebrow="CUSTOMER DATA" title="Contacts" description="Store consent and suppression status before using contacts for campaigns."/>
        <div className="contact-groups-panel">
          <div className="contact-groups-heading"><div><h2>Contact groups</h2><p>Organise contacts into reusable audiences. A contact can belong to more than one group.</p></div><span>{contactGroups.length} group(s)</span></div>
          {canAgent && <details className="contact-group-management"><summary>Manage groups</summary><form className="contact-group-create" onSubmit={createContactGroup}>
            <input aria-label="New group name" value={contactGroupName} onChange={(event) => setContactGroupName(event.target.value)} maxLength={80} required placeholder="e.g. Returning customers"/>
            <input aria-label="Group description (optional)" value={contactGroupDescription} onChange={(event) => setContactGroupDescription(event.target.value)} maxLength={280} placeholder="Description (optional)"/>
            <button className="secondary-button compact" type="submit" disabled={busy || !contactGroupName.trim()}><Plus size={14}/> Create group</button>
          </form></details>}
          <div className="contact-group-filters">
            <button type="button" className={contactGroupFilter === "all" ? "active" : ""} onClick={() => setContactGroupFilter("all")}>All contacts <span>{totalContacts}</span></button>
            {contactGroups.map((group) => <button type="button" key={group.id} className={contactGroupFilter === group.id ? "active" : ""} onClick={() => { setContactGroupFilter(group.id); setContactPage(0); }}>{group.name} <span>{group.contact_count}</span></button>)}
            {!contactGroups.length && <small>No groups created yet.</small>}
          </div>
          {canAgent && contactGroups.length > 0 && <details className="contact-group-management"><summary>Edit or remove groups</summary><div className="contact-group-manage-list">{contactGroups.map((group) => <div className="contact-group-manage-row" key={group.id}>
            {editingContactGroup === group.id ? <form onSubmit={(event) => { event.preventDefault(); void saveContactGroupName(group); }}><input aria-label="Group name" maxLength={80} required value={editingContactGroupName} onChange={(event) => setEditingContactGroupName(event.target.value)}/><button type="submit" className="secondary-button compact">Save</button><button type="button" className="text-button" onClick={() => setEditingContactGroup("")}>Cancel</button></form> : <><span><strong>{group.name}</strong>{group.description && <small>{group.description}</small>}</span><div><button type="button" className="text-button" onClick={() => { setEditingContactGroup(group.id); setEditingContactGroupName(group.name); }}>Rename</button><button type="button" className="text-button danger" onClick={() => void deleteContactGroup(group)}>Delete</button></div></>}
          </div>)}</div></details>}
        </div>
        <div className="consent-summary">
          <span className="consent-summary-label">This page</span>
          {(["opted_in", "opted_out", "unknown"] as const).map((status) => (
            <span className="consent-summary-chip" key={status}><Status status={status}/><b>{pageConsent[status] ?? 0}</b></span>
          ))}
          <span className="consent-summary-note">Only opted-in contacts are eligible for campaign delivery.</span>
        </div>
        {isAdmin&&<div className="panel-grid-2"><Suspense fallback={<div className="panel" role="status">Loading contact import…</div>}><ContactCsvImport tenantId={tenantId} groups={contactGroups} onImported={() => { void loadWorkspace(); void loadContactGroups(); }}/></Suspense>
        <form className="panel form-panel" onSubmit={addContact}><h2>Add contact</h2><div className="form-grid"><div className="field"><label htmlFor="contact-phone">Phone number (E.164) *</label><input id="contact-phone" value={contactPhone} onChange={(e)=>setContactPhone(e.target.value)} required pattern="\+[1-9][0-9]{7,14}" placeholder="+2547XXXXXXXX"/></div><div className="field"><label htmlFor="contact-name">Display name</label><input id="contact-name" value={contactName} onChange={(e)=>setContactName(e.target.value)} placeholder="Customer name"/></div></div><label className="checkbox-line"><input type="checkbox" checked={contactOptIn} onChange={(e)=>setContactOptIn(e.target.checked)}/> I have verifiable permission to send WhatsApp messages to this contact.</label>{contactOptIn&&<div className="field"><label htmlFor="contact-consent-source">Consent source / record *</label><input id="contact-consent-source" value={contactConsentSource} onChange={(e)=>setContactConsentSource(e.target.value)} required placeholder="e.g. website signup form, 2026-10-16"/></div>}<div className="field"><label>Contact groups</label><div className="contact-create-groups">{contactGroups.length ? contactGroups.map((group) => <label key={group.id}><input type="checkbox" checked={newContactGroupIds.includes(group.id)} onChange={(event) => setNewContactGroupIds((current) => event.target.checked ? [...current, group.id] : current.filter((id) => id !== group.id))}/>{group.name}</label>) : <small className="muted">Create a group above to organise this contact.</small>}</div></div><div className="form-actions"><span className="muted small">Unconfirmed contacts are not eligible for campaigns.</span><button className="primary-button" disabled={busy}><Plus size={15}/> Add contact</button></div></form></div>}
        <div className="section-header">
          <div><h2>Contact list</h2><p>{contacts.length ? `Showing ${contactPage * 100 + 1}–${contactPage * 100 + contacts.length} of ${totalContacts} contact(s)` : `${totalContacts} contact(s)`}</p></div>
          <div className="search-field"><Search size={16}/><input aria-label="Search contacts" value={contactSearch} onChange={(e)=>{setContactSearch(e.target.value);setContactPage(0);}} placeholder="Search all contacts…"/></div>
        </div>
        <div className="source-list">
          <div className="source-table-head contact-head"><span>CONTACT</span><span>CONSENT</span><span>SOURCE</span><span>HISTORY / ACTION</span></div>
          {contactsLoading?<Empty icon={<LoaderCircle size={22} className="spin"/>} title={contactSearch.trim()?"Searching contacts":"Loading contacts"} text="Contact results will appear here."/>:filteredContacts.length===0?<Empty icon={<Users size={24}/>} title={contactSearch.trim()?"No matching contacts":"No contacts yet"} text={contactSearch.trim()?"Try a different name or phone number.":"Add a contact to start building your consent based audience."}/>:filteredContacts.map(c=><div className="source-row contact-row" key={c.id}>
            <div className="source-main"><div className="source-icon"><Users size={17}/></div><div className="source-text"><strong>{c.display_name||"Unnamed contact"}</strong><span className="contact-phone">{c.phone_e164}</span></div></div>
            <div><Status status={c.consent_status}/></div><div className="source-added">{c.consent_source||"No consent record"}</div>
            <div className="row-actions contact-actions">
              <button type="button" className="secondary-button compact" onClick={()=>void showConsentHistory(c)}>History</button>
              {isAdmin&&c.consent_status!=="opted_in"&&<button type="button" className="secondary-button compact" onClick={()=>{setConsentTarget(consentTarget===c.id?"":c.id);setConsentRecordSource("");}}>Record opt-in</button>}
              {canAgent&&<button type="button" className="secondary-button compact" onClick={()=>setContactGroupEditor(contactGroupEditor===c.id?"":c.id)}>Groups ({(contactGroupMembers[c.id] ?? []).length})</button>}
              {contactGroupEditor===c.id&&<div className="contact-row-groups"><strong>Group membership</strong>{contactGroups.length ? contactGroups.map(group=><label key={group.id}><input type="checkbox" checked={(contactGroupMembers[c.id] ?? []).includes(group.id)} onChange={(event)=>void toggleContactGroup(c.id,group.id,event.target.checked)}/>{group.name}</label>) : <small>Create a group above to organise this contact.</small>}</div>}
              {isAdmin&&c.consent_status!=="opted_out"&&<button type="button" className="secondary-button compact" onClick={()=>void optOut(c)}>Suppress</button>}
              {consentTarget===c.id&&<form className="consent-inline" onSubmit={(event)=>void recordOptIn(c,event)}><label htmlFor="consent-evidence">Evidence or source *</label><input id="consent-evidence" required value={consentRecordSource} onChange={(event)=>setConsentRecordSource(event.target.value)} placeholder="Form, date, or recorded request"/><button className="primary-button compact">Save opt-in</button></form>}
            </div>
          </div>)}
        </div>
        <div className="pagination-controls"><button className="secondary-button compact" disabled={contactPage===0} onClick={()=>setContactPage((page)=>Math.max(0,page-1))}>Previous</button><span>Page {contactPage+1}</span><button className="secondary-button compact" disabled={!contactHasMore} onClick={()=>setContactPage((page)=>page+1)}>Next</button></div>
        {searchContactHistory&&<div className="panel form-panel consent-history"><div className="section-header"><div><h2>Consent history · {searchContactHistory.contact.display_name||searchContactHistory.contact.phone_e164}</h2><p>Latest 50 opt-in and opt-out changes</p></div><button className="secondary-button compact" onClick={()=>setSearchContactHistory(null)}>Close</button></div>{searchContactHistory.events.length?searchContactHistory.events.map(event=><div className="consent-event" key={event.id}><Status status={event.consent_status}/><span>{event.previous_status?event.previous_status+" → ":""}{event.consent_status}</span><span>{event.consent_source||"No source recorded"}</span><time>{new Date(event.changed_at).toLocaleString()}</time></div>):<p className="muted small">No consent changes have been recorded.</p>}</div>}
      </section>}
      {view === "Alerts" && <section className="content">
        <PageHeading eyebrow="WORKSPACE MONITORING" title="Alerts" description="Delivery failures and operational issues reported by the official WhatsApp Cloud API."/>
        <div className="panel">
          <div className="section-toolbar"><div><strong>{notificationUnread} unread alerts</strong><p className="muted small">Alerts are scoped to this business account and your workspace membership.</p></div><div className="row-actions"><button className="secondary-button compact" onClick={()=>void loadNotifications()}><RefreshCw size={14}/> Refresh</button><button className="secondary-button compact" onClick={()=>void markAllNotificationsRead()} disabled={notificationUnread===0}>Mark all read</button></div></div>
          {notifications.length===0 ? <Empty icon={<Bell size={22}/>} title="No alerts yet" text="Billing reminders, subscription updates, provider delivery failures and send errors will appear here."/> : <div className="notification-list" role="list" aria-label="Workspace alerts">{notifications.map((item)=><article role="listitem" className={"notification-item "+(item.read_at?"is-read":"is-unread")} key={item.id}><div className={"notification-severity "+item.severity}>{item.severity}</div><div className="notification-copy"><div className="notification-heading"><strong>{item.title}</strong><time>{new Date(item.created_at).toLocaleString()}</time></div><p>{item.body}</p>{item.metadata?.error_code&&<small>Error code: {String(item.metadata.error_code)}</small>}{item.metadata?.error_title&&<small>{String(item.metadata.error_title)}</small>}{item.entity_id&&<small>Reference: {item.entity_id}</small>}</div>{!item.read_at&&<button className="secondary-button compact" onClick={()=>void markNotificationRead(item.id)}>Mark read</button>}</article>)}</div>}
        </div>
      </section>}
      {view === "Templates" && <Suspense fallback={<section className="content"><div className="panel" role="status">Loading templates…</div></section>}><TemplatesPage tenantId={tenantId} isAdmin={isAdmin} metaConnected={Boolean(metaStatus?.enabled && metaStatus?.verified)} onNotice={setNotice}/></Suspense>}
      {view === "Campaigns" && <section className="content"><PageHeading eyebrow="OUTBOUND MESSAGING" title="Campaigns" description="Campaigns use only Meta-approved templates and contacts with recorded opt-in consent."/>
        {isAdmin && <div className="flex justify-end"><button type="button" className="primary-button" onClick={() => setShowCampaignComposer((open) => !open)}><Plus size={15}/>{showCampaignComposer ? "Close composer" : "Create campaign"}</button></div>}
        {showCampaignComposer && isAdmin && <form className="panel form-panel" onSubmit={createCampaign}>
          <h2>Create campaign</h2>
          <div className="form-grid">
            <div className="field"><label htmlFor="campaign-name">Campaign name *</label><input id="campaign-name" value={campaignName} onChange={(e)=>setCampaignName(e.target.value)} required maxLength={180} placeholder="October customer update"/></div>
            <div className="field"><label htmlFor="campaign-schedule">Schedule (optional)</label><input id="campaign-schedule" type="datetime-local" value={campaignScheduledAt} onChange={(e)=>setCampaignScheduledAt(e.target.value)}/><small className="muted">Leave blank for a manual draft. Scheduled campaigns send in 10-recipient batches.</small></div>
          </div>
          <div className="field"><label htmlFor="campaign-template">Approved template *</label><select id="campaign-template" value={campaignTemplate} onChange={(e)=>{setCampaignTemplate(e.target.value);setCampaignVariableValues({});}} required><option value="">Choose template…</option>{approvedTemplates.map(t=><option value={t.id} key={t.id}>{t.meta_template_name} · {t.language_code}</option>)}</select>{approvedTemplates.length===0&&<small className="muted">No approved templates found. Connect Meta and sync templates in Integrations.</small>}</div>
          {unsupportedMediaHeader&&<div className="inline-notice" role="status">This template has a media header. The campaign composer currently supports text headers, body variables, and URL button variables.</div>}
          {selectedTemplateParts.length>0&&<div className="template-variable-panel"><strong>Personalize this template</strong><p>These values will be the same for every selected recipient.</p>{selectedTemplateParts.map(part=><div className="template-variable-part" key={part.componentIndex}><small>{part.type.toUpperCase()} preview</small><p>{(()=>{let placeholderIndex=0;return part.text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,(match)=>campaignVariableValues[part.componentIndex+":"+(placeholderIndex++)]?.trim()||match);})()}</p>{part.variables.map((variable,index)=><div className="field" key={part.componentIndex+":"+index}><label htmlFor={`campaign-variable-${part.componentIndex}-${index}`}>{part.type==="body"?"Body":part.type==="header"?"Header":"Button URL"} · {'{{'+variable+'}}'}</label><input id={`campaign-variable-${part.componentIndex}-${index}`} required value={campaignVariableValues[part.componentIndex+":"+index]??""} onChange={(e)=>setCampaignVariableValues((values)=>({...values,[part.componentIndex+":"+index]:e.target.value}))} placeholder={'Value for '+variable}/></div>)}</div>)}</div>}
          <div className="field campaign-recipient-field"><label htmlFor="campaign-recipient-search">Find opted-in recipients</label><p className="field-hint">Only contacts with recorded opt-in are listed. Selected contacts stay selected as you move between pages.</p><select aria-label="Filter campaign recipients by group" value={campaignRecipientGroupFilter} onChange={(event)=>{setCampaignRecipientGroupFilter(event.target.value);setCampaignRecipientsPage(0);}}><option value="all">All opted-in contacts</option>{contactGroups.map(group=><option key={group.id} value={group.id}>{group.name} · {group.contact_count}</option>)}</select><div className="search-field"><Search size={16}/><input id="campaign-recipient-search" aria-label="Search opted-in recipients" value={campaignSearch} onChange={(e)=>{setCampaignSearch(e.target.value);setCampaignRecipientsPage(0);}} placeholder="Search name or phone"/></div><div className="row-actions"><button type="button" className="secondary-button compact" disabled={campaignRecipientsLoading||campaignRecipients.length===0} onClick={()=>setCampaignContacts(current=>{const pageIds=campaignRecipients.map(contact=>contact.id);const pageSelected=pageIds.every(id=>current.includes(id));return pageSelected?current.filter(id=>!pageIds.includes(id)):Array.from(new Set([...current,...pageIds]));})}>{campaignRecipients.length>0&&campaignRecipients.every(contact=>campaignContacts.includes(contact.id))?"Clear this page":"Select this page"}</button></div><div className="contact-select">{campaignRecipientsLoading?<div className="contact-search-state"><LoaderCircle size={15} className="spin"/> Loading recipients…</div>:campaignRecipients.map(c=><label key={c.id} className="checkbox-line"><input type="checkbox" checked={campaignContacts.includes(c.id)} onChange={(e)=>setCampaignContacts(list=>e.target.checked?[...list,c.id]:list.filter(id=>id!==c.id))}/><span className="campaign-contact-name">{c.display_name||"Unnamed contact"}<small>{c.phone_e164}</small></span></label>)}{!campaignRecipientsLoading&&campaignRecipients.length===0&&<div className="contact-search-state">{campaignSearch.trim()?"No opted-in contacts match this search.":"No opted-in contacts on this page."}</div>}</div><div className="pagination-controls compact-pagination"><button type="button" className="secondary-button compact" disabled={campaignRecipientsPage===0} onClick={()=>setCampaignRecipientsPage(page=>Math.max(0,page-1))}>Previous</button><span>Page {campaignRecipientsPage+1} of {Math.max(1, Math.ceil(campaignRecipientsTotal/100))} · {campaignRecipientsTotal} eligible</span><button type="button" className="secondary-button compact" disabled={!campaignRecipientsHasMore} onClick={()=>setCampaignRecipientsPage(page=>page+1)}>Next</button></div></div>
          <div className="form-actions"><span className="muted small">{campaignContacts.length} recipient(s) selected</span><div className="flex gap-2"><button type="button" className="secondary-button" onClick={() => setShowCampaignComposer(false)} disabled={busy}>Cancel</button><button className="primary-button" disabled={busy}><Plus size={15}/> Save draft</button></div></div>
        </form>}
        <div className="section-header"><div><h2>Campaign history</h2><p>Batches send automatically in groups of 10 until the campaign finishes.</p></div></div>
        <div className="campaign-safety-chips"><span><ShieldCheck size={12}/> Approved templates only</span><span><Users size={12}/> Opted-in audience</span><span><RefreshCw size={12}/> Auto-batched sending</span></div>
        <div className="source-list"><div className="source-table-head campaign-head"><span>CAMPAIGN</span><span>STATUS</span><span>CREATED</span><span/></div>{campaigns.length===0?<Empty icon={<Zap size={24}/>} title="No campaigns" text="Create a campaign draft above."/>:campaigns.map(c=><div className="source-row campaign-row" key={c.id}><div className="source-main"><div className="source-icon"><Zap size={17}/></div><div className="source-text"><button type="button" className="campaign-name-button" onClick={()=>void openCampaign(c)}>{c.name}</button><small>{templates.find(t=>t.id===c.template_id)?.meta_template_name||"Template unavailable"}</small></div></div><div><Status status={c.status==="draft"&&c.scheduled_at?"scheduled":c.status}/></div><div className="source-added">{c.status==="draft"&&c.scheduled_at?new Date(c.scheduled_at).toLocaleString():new Date(c.created_at).toLocaleDateString()}</div><div className="row-actions"><button className="secondary-button compact" onClick={()=>void openCampaign(c)}>Details</button>{isAdmin&&["draft","paused","running"].includes(c.status)&&<button className="secondary-button compact" aria-label={`${c.status==="running"?"Continue":"Send"} campaign batch: ${c.name}`} onClick={()=>void launchCampaign(c.id)} disabled={busy || tenantPlan?.can_send === false}>{c.status==="running"?"Continue batch":"Send batch"} <ArrowUpRight size={13}/></button>}</div></div>)}</div>
      </section>}
      {view === "Inbox" && <section className="content inbox-content">
        <div className="inbox-page-header"><div><h1>Inbox</h1><p>{metaStatus?.display_phone_number ? `WhatsApp conversations for ${metaStatus.display_phone_number}` : "Conversations with your WhatsApp contacts"}</p></div></div>
        <div className={selectedConversation ? "inbox-layout has-selection" : "inbox-layout"}>
          <div className="conversation-list">
            <div className="inbox-list-title"><strong>Conversations</strong><span>{filteredConversations.length} loaded · {unreadCount} unread {unreadCountIsTotal ? "in workspace" : "loaded"}</span></div>
            <div className="inbox-filters">
              <div className="search-field"><Search size={14}/><input aria-label="Search conversations" value={conversationSearch} onChange={e=>setConversationSearch(e.target.value)} placeholder="Search name or phone"/></div>
              <div className="inbox-filter-row">
                <div className="inbox-status-tabs" role="group" aria-label="Filter by status">
                  {[["open", "Open"], ["pending", "Pending"], ["resolved", "Resolved"], ["unread", "Unread"], ["all", "All"]].map(([value, label]) => (
                    <button key={value} type="button" className={conversationStatusFilter === value ? "active" : ""} aria-pressed={conversationStatusFilter === value} onClick={() => setConversationStatusFilter(value)}>{label}</button>
                  ))}
                </div>
                <select aria-label="Filter by assignee" value={conversationAssigneeFilter} onChange={e=>setConversationAssigneeFilter(e.target.value)}><option value="all">All assignments</option><option value="mine">Assigned to me</option><option value="unassigned">Unassigned</option>{teamMembers.map(member=><option key={member.user_id} value={member.user_id}>{member.name}</option>)}</select>
              </div>
            </div>
            {filteredConversations.length===0?<Empty icon={<MessageCircle size={22}/>} title={conversations.length?"No matching conversations":"No conversations yet"} text={conversations.length?"Try changing your search or filters.":isAdmin&&metaStatus?.enabled&&!metaAppSecretSaved?"This number is connected, but inbound messages are rejected until this account's Meta app secret is saved in Integrations.":metaStatus?.enabled?"New messages from your contacts will appear here.":"Connect your WhatsApp number to see messages here."}/>:filteredConversations.map(c=>{
              const assignee=teamMembers.find(member=>member.user_id===c.assigned_to);
              return <div className="conversation-row" key={c.id}>
                <button className={selectedConversation===c.id?"conversation-item selected":"conversation-item"} onClick={()=>setSelectedConversation(c.id)}>
                  <div className="conversation-avatar">{(c.contacts?.display_name||c.contacts?.phone_e164||"?").slice(0,1).toUpperCase()}</div>
                  <div className="conversation-summary">
                    <div className="conversation-summary-top"><strong>{c.contacts?.display_name||c.contacts?.phone_e164||"Unknown contact"}</strong><span className="conversation-aside">{c.unread&&<span className="unread-indicator" role="img" aria-label="Unread conversation" title="Unread conversation"/>}<small className="conversation-time">{relativeTime(c.last_message_at)}</small></span></div>
                    <div className="conversation-meta"><span className={"conversation-status is-"+c.status}>{c.status}</span><small>{assignee?"With "+assignee.name:"Unassigned"}</small></div>
                  </div>
                </button>
              </div>;
            })}
            {conversationHasMore&&<button type="button" className="secondary-button compact inbox-load-more" onClick={()=>{const next=conversationLimit+100;setConversationLimit(next);void loadInbox(next,true);}}>Load 100 older conversations</button>}
          </div>
          <div className="chat-panel">
            {!selectedConversation?<div className="empty-chat"><div className="empty-chat-icon"><MessageCircle size={26}/></div><strong>Choose a conversation</strong><span>Select a contact to read and reply to their messages.</span><div className="empty-chat-tips"><span>Assign an owner</span><span>Reply inside 24h</span><span>Leave a private note</span></div></div>:<>
              <div className="chat-header"><button type="button" className="inbox-back-button" onClick={()=>setSelectedConversation("")}><ArrowLeft size={16}/> Conversations</button><div className="chat-contact-heading"><strong>{conversations.find(c=>c.id===selectedConversation)?.contacts?.display_name||conversations.find(c=>c.id===selectedConversation)?.contacts?.phone_e164}</strong><span>{conversations.find(c=>c.id===selectedConversation)?.contacts?.phone_e164}</span></div>{(()=>{const c=conversations.find(x=>x.id===selectedConversation);return c?<div className="chat-head-actions"><span className={"chat-status is-"+c.status}>{c.status}</span>{(isAdmin||activeTenant?.role==="agent")&&<label className="assignment-control"><span>Assigned to</span><select aria-label="Assign conversation" value={c.assigned_to||""} onChange={e=>void assignConversation(c,e.target.value)}><option value="">Unassigned</option>{teamMembers.map(member=><option key={member.user_id} value={member.user_id}>{member.name}</option>)}</select></label>}{canAgent&&c.status!=="resolved"&&<button className="secondary-button compact" onClick={()=>void resolveConversation(c)}>Resolve</button>}</div>:null})()}</div>
              <div ref={chatMessagesRef} className="chat-messages" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions text">{messageHasMore&&<button type="button" className="secondary-button compact" onClick={()=>void loadOlderMessages()} disabled={loadingOlderMessages}>{loadingOlderMessages?"Loading earlier messages…":"Load earlier messages"}</button>}{messages.length===0?<div className="chat-empty"><MessageCircle size={22}/><strong>No messages yet</strong><span>Incoming and outgoing WhatsApp messages will appear here.</span></div>:messages.map(m=><div key={m.id} className={m.is_note?"message-bubble internal-note":m.direction==="outbound"?"message-bubble outbound":"message-bubble inbound"}>{m.body&&<p>{m.body}</p>}{m.media_id&&m.message_type&&<MessageMedia mediaId={m.media_id} type={m.message_type} filename={m.filename} tenantId={tenantId} userId={user?.id ?? ""}/>}<small>{m.is_note?"Internal note · "+(m.author_id===user?.id?"You":"Teammate"):m.actor_type}{m.status?" · "+m.status:""} · {new Date(m.created_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</small></div>)}</div>
              {canAgent?<><div className="composer-tabs"><button type="button" className={composerMode==="reply"?"active":""} onClick={()=>setComposerMode("reply")}>Reply</button><button type="button" className={composerMode==="note"?"active":""} onClick={()=>{setComposerMode("note");setSelectedFile(null);setUploadedMediaId("");setUploadedMediaToken("");setUploadProgress(null);}}>Internal note</button></div><form className="chat-reply" onSubmit={sendReply}>
                <div className="chat-reply-body">
                  {composerMode==="reply"&&<div className="chat-attachment-row">
                    <input ref={fileInputRef} type="file" hidden accept="image/jpeg,image/png,video/mp4,video/3gpp,audio/ogg,audio/mpeg,audio/mp4,audio/aac,audio/amr,application/pdf,text/plain,application/msword,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation" onChange={event=>{const file=event.target.files?.[0]??null;if(file&&file.size>8*1024*1024){setNotice("File exceeds the 8 MB upload limit.");setSelectedFile(null);setUploadedMediaId("");setUploadedMediaToken("");}else{setSelectedFile(file);let cachedId="",cachedToken="";if(file){try{const cached=JSON.parse(sessionStorage.getItem("mobiwave:uploaded-media:"+tenantId+":"+selectedConversation+":"+file.name+":"+file.size+":"+file.lastModified)??"null");if(cached&&typeof cached.media_id==="string"&&typeof cached.media_token==="string"){cachedId=cached.media_id;cachedToken=cached.media_token;}}catch{/* optional session cache */}}setUploadedMediaId(cachedId);setUploadedMediaToken(cachedToken);setUploadProgress(null);}event.target.value="";}}/>
                    <button type="button" className="composer-attach-button" onClick={()=>fileInputRef.current?.click()} disabled={busy} aria-label="Attach file" title="Attach file"><Paperclip size={17}/></button>
                    {selectedFile&&<span className="composer-selected-file">{selectedFile.name} · {formatMediaSize(selectedFile.size)}<button type="button" className="icon-button" aria-label="Remove attachment" onClick={()=>{uploadXhrRef.current?.abort();if(selectedFile){try{sessionStorage.removeItem("mobiwave:uploaded-media:"+tenantId+":"+selectedConversation+":"+selectedFile.name+":"+selectedFile.size+":"+selectedFile.lastModified);}catch{/* optional */}}setSelectedFile(null);setUploadedMediaId("");setUploadedMediaToken("");setUploadProgress(null);}} disabled={busy}><X size={13}/></button></span>}
                    {uploadProgress!==null&&<span className="muted small" role="status">{uploadProgress===100?"Uploaded · sending":"Uploading "+uploadProgress+"%"}</span>}
                    {busy&&uploadXhrRef.current&&<button type="button" className="secondary-button compact" onClick={()=>uploadXhrRef.current?.abort()}>Cancel upload</button>}
                  </div>}
                  <textarea className={composerMode==="reply"?"has-attachment-control":""} aria-label={composerMode==="note"?"Internal note":"Message reply"} value={replyText} onChange={e=>setReplyText(e.target.value)} placeholder={composerMode==="note"?"Write a note for your team…":"Reply within the 24-hour service window…"} required={!selectedFile}/>
                  <small className="composer-hint">{composerMode==="note"?"Private note · only your team can see this.":"Official Cloud API · replies require an open 24-hour service window."}<span>{replyText.length}</span></small>
                </div>
                {uploadProgress!==null&&<div className="upload-progress-track" role="progressbar" aria-label="Attachment upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={uploadProgress}><div className="upload-progress-value" style={{width:uploadProgress+"%"}}/></div>}
                <button className="primary-button" disabled={busy||(!replyText.trim()&&!selectedFile)}>{busy?"Sending…":composerMode==="note"?"Add note":"Send"} <Send size={15}/></button>
              </form></>:<p className="read-only-inbox">Your account role has read-only inbox access.</p>}
            </>}
          </div>
        </div>
      </section>}
      {view === "Integrations" && <section className="content">
        <PageHeading eyebrow="WHATSAPP & DEVELOPER TOOLS" title="Integrations" description="Connect and verify the official Meta WhatsApp Cloud API for this business account."/>
        <div className="integration-health">
          {[
            { label: "WhatsApp number", value: metaStatus?.enabled && metaStatus?.verified ? "Connected" : metaStatus?.verified ? "Verify token" : "Not connected", hint: metaStatus?.display_phone_number || "Official Meta Cloud API", tone: metaStatus?.enabled && metaStatus?.verified ? "success" : "warning", href: "#integration-connection" },
            { label: "Approved templates", value: String(approvedTemplates.length), hint: `${templates.length} synced from Meta`, tone: approvedTemplates.length ? "success" : "warning", href: "#integration-connection" },
            ...(tierFeatureAvailable("webhooks") ? [{ label: "Customer webhooks", value: String(webhooks.filter((webhook) => webhook.enabled).length), hint: `${webhooks.length} endpoint(s) configured`, tone: webhooks.some((webhook) => webhook.enabled) ? "success" : "neutral", href: "#integration-customer-webhooks" }] : []),
          ].map((card) => (
            <a className={"integration-health-card is-" + card.tone} href={card.href} key={card.label}>
              <span className="integration-health-label">{card.label}</span>
              <strong>{card.value}</strong>
              <small>{card.hint}</small>
            </a>
          ))}
        </div>
        <div className="integration-card" id="integration-connection">
          <div className="integration-head"><div className="integration-logo"><MessageCircle size={24}/></div><div><strong>WhatsApp Business Platform</strong><p>Official Meta Cloud API</p></div><Status status={metaStatus?.enabled&&metaStatus?.verified?"connected":metaStatus?.verified?"verified":"not connected"}/></div>
          {isAdmin&&metaStatus&&!metaAppSecretSaved&&<div className="inline-notice" role="alert">Meta signs every webhook with this account's app secret, and inbound events are rejected without it. Save the secret below to receive messages.</div>}
          <div className="checklist">
            <SetupRow done={Boolean(metaStatus?.phone_number_id)} label="Business number details saved" detail="Phone Number ID and WABA ID are stored for this business account."/>
            <SetupRow done={metaAppSecretSaved} label="This account's Meta app secret saved" detail="Used to verify signed webhooks for this client's Meta app."/>
            <SetupRow done={Boolean(metaStatus?.verified)} label="Credentials verified" detail="MobiWave successfully checked the number with Meta Graph API."/>
            <SetupRow done={Boolean(metaStatus?.enabled && metaStatus?.verified)} label="Meta webhook connection" detail={metaStatus?.webhook_verified_at ? `Meta GET handshake recorded ${new Date(metaStatus.webhook_verified_at).toLocaleString()} via ${metaStatus.webhook_verification_source === "platform_legacy_token" ? "the platform token" : "this workspace's verification token"}.` : metaStatus?.enabled && metaStatus?.verified ? "Meta credentials are verified and the integration is active. Meta's webhook callback is configured as verified; MobiWave has not retained a separate GET-handshake audit timestamp. This audit gap does not mean Meta verification is pending." : "Complete Meta connection verification before relying on webhook delivery."}/>
            <SetupRow done={Boolean(metaStatus?.enabled&&metaStatus?.verified)} label="Meta app subscribed to this WABA" detail="Connection verification subscribes this app to the saved WhatsApp Business Account for webhook events."/>
            <SetupRow done={Boolean(metaStatus?.enabled&&metaStatus?.verified)} label="Messaging enabled" detail="Messaging is enabled after credentials are verified and WABA event delivery is subscribed."/>
          </div>
          <p className="muted small">This business account's Meta access token and app secret are encrypted server-side and never returned to the browser. Saving credentials does not itself verify or enable the connection.</p>
          {isAdmin&&<form onSubmit={saveMeta} className="integration-form">
            <h2>1. Connect your WhatsApp number</h2>
            <div className="form-grid"><div className="field"><label htmlFor="meta-phone-id">Phone Number ID *</label><input id="meta-phone-id" value={metaPhoneId} onChange={(e)=>setMetaPhoneId(e.target.value)} required pattern="[0-9]{5,30}" placeholder="Numeric ID from Meta"/></div><div className="field"><label htmlFor="meta-waba-id">WhatsApp Business Account ID *</label><input id="meta-waba-id" value={metaWabaId} onChange={(e)=>setMetaWabaId(e.target.value)} required pattern="[0-9]{5,30}" placeholder="Numeric WABA ID"/></div></div>
            <div className="field"><label htmlFor="meta-waba-timezone">Messaging-account timezone</label><input id="meta-waba-timezone" value={metaWabaTimezone} onChange={(e)=>setMetaWabaTimezone(e.target.value)} maxLength={64} placeholder="Africa/Nairobi"/><small>Used for the monthly Meta service-message allowance reset. Match the timezone shown in WhatsApp Manager.</small></div>
            <div className="field"><label htmlFor="client-meta-access-token">Meta access token{metaTokenSaved ? "" : " *"}</label><input id="client-meta-access-token" type="password" value={metaToken} onChange={(e)=>setMetaToken(e.target.value)} required={!metaTokenSaved} minLength={metaToken ? 40 : undefined} autoComplete="off" placeholder={metaTokenSaved ? "Leave blank to keep the saved token" : "Paste Meta access token"}/><small>{metaTokenSaved ? "A token is saved for this business. Leave blank to keep it, or enter a replacement." : "Required for first setup."} The saved value is never shown again.</small></div>
            <div className="field"><label htmlFor="client-meta-app-secret">This client's Meta app secret{metaAppSecretSaved ? "" : " *"}</label><input id="client-meta-app-secret" type="password" value={metaAppSecret} onChange={(e)=>setMetaAppSecret(e.target.value)} required={!metaAppSecretSaved} minLength={metaAppSecret ? 32 : undefined} maxLength={32} pattern="[A-Fa-f0-9]{32}" autoComplete="new-password" spellCheck={false} placeholder="32-character secret from this client's Meta app"/><small>{metaAppSecretSaved ? "A secret is saved for this business. Leave blank to keep it, or enter a replacement." : "Enter the app secret from the Meta Developer app connected to this business. It is required for first setup."} The saved value is never shown again.</small></div>
            <div className="form-actions"><button className="primary-button" disabled={busy}>{busy?"Saving…":"Encrypt and save credentials"}</button><button type="button" className="secondary-button" onClick={()=>void verifyMeta()} disabled={busy}><ShieldCheck size={15}/> Verify connection</button><button type="button" className="secondary-button" onClick={()=>void syncTemplates()} disabled={busy}><RefreshCw size={15}/> Sync templates</button></div>
          </form>}
          {metaStatus?.display_phone_number&&<div className="connected-detail"><Check size={15}/> Connected number: {metaStatus.display_phone_number}{metaStatus.verified_name?" · "+metaStatus.verified_name:""}</div>}
        </div>
        {metaAllowance?.connected && <div className="panel form-panel" id="integration-allowance">
          <h2>Meta service-message allowance</h2>
          <p className="muted small">
            The first <strong>{new Intl.NumberFormat("en-KE").format(metaAllowance.free_limit ?? 1000)}</strong> delivered service messages
            each month are free for this business phone number. Marketing, utility and authentication templates are billed from the first
            delivered message. This allowance is separate from your MobiWave plan.
          </p>
          <div className="form-grid">
            <div className="field">
              <span className="field-label">Free service messages used</span>
              <strong>{metaAllowance.free_service_used == null ? "Unavailable" : new Intl.NumberFormat("en-KE").format(metaAllowance.free_service_used)} / {new Intl.NumberFormat("en-KE").format(metaAllowance.free_limit ?? 1000)}</strong>
              <small className="muted small">{metaAllowance.free_service_remaining == null ? "Allowance remaining unavailable" : `${new Intl.NumberFormat("en-KE").format(metaAllowance.free_service_remaining)} free service message(s) remaining`}</small>
            </div>
            <div className="field">
              <span className="field-label">Billable delivered this month</span>
              <strong>{metaAllowance.billable_delivered == null ? "Unavailable" : new Intl.NumberFormat("en-KE").format(metaAllowance.billable_delivered)}</strong>
              <small className="muted small">{Object.keys(metaAllowance.billable_by_category ?? {}).length ? Object.entries(metaAllowance.billable_by_category ?? {}).map(([category, count]) => `${category}: ${new Intl.NumberFormat("en-KE").format(Number(count))}`).join(" · ") : metaAllowance.has_pricing_data === false ? "No pricing data returned by Meta yet" : "Billable category breakdown unavailable"}</small>
            </div>
            <div className="field">
              <span className="field-label">Messaging limit</span>
              <strong>{metaAllowance.messaging_limit_tier ?? "Not reported yet"}</strong>
              <small className="muted small">Number quality: {metaAllowance.quality_rating ?? "Not reported yet"}</small>
            </div>
          </div>
          <div aria-hidden style={{ height: 8, background: "var(--color-hairline)", borderRadius: 999, overflow: "hidden", marginTop: 8 }}>
            <div style={{ width: `${metaAllowance.free_service_used == null ? 0 : Math.min(100, Math.round((metaAllowance.free_service_used / Math.max(1, metaAllowance.free_limit ?? 1000)) * 100))}%`, height: "100%", background: "var(--color-success)" }} />
          </div>
          <p className="muted small" style={{ marginTop: 8 }}>
            {metaAllowance.has_pricing_data === false
              ? "No delivered message with Meta pricing details has been recorded yet. Send a test message and check again."
              : `Resets ${metaAllowance.period_end ? new Date(metaAllowance.period_end).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" }) : "at the start of next month"} (${metaAllowance.waba_timezone ?? "Africa/Nairobi"}).`}
            {metaAllowance.unknown_pricing != null && metaAllowance.unknown_pricing > 0 ? ` ${metaAllowance.unknown_pricing} delivered message(s) did not include pricing details.` : ""}
          </p>
          <p className="muted small">Without a payment method on the WhatsApp Business Account, Meta stops delivery after the free service-message allowance. Keep a valid payment method in Meta Billing.</p>
        </div>}
        {metaStatus?.enabled && metaStatus?.verified && <MetaBillingPanel tenantId={tenantId as string} canManage={isAdmin}/>}
        <div className="panel form-panel" id="integration-webhook">
          <h2>2. Configure Meta's webhook callback</h2>
          <p className="muted small">Meta requires a callback URL and verification token. Configure these in your Meta app and subscribe to the messages field before verifying the connection. The token is stored as a hash and shown only when generated; it cannot be retrieved after leaving this screen.</p>
          <div className="field"><span className="field-label">Callback URL</span><div className="copyable-value"><code>{META_WEBHOOK_CALLBACK_URL}</code><button type="button" className="secondary-button compact" onClick={()=>void copyIntegrationValue(META_WEBHOOK_CALLBACK_URL,"Callback URL")}>Copy URL</button></div></div>
          <div className="field"><span className="field-label">Webhook verification token</span>{metaWebhookToken?<div className="copyable-value"><code>{metaWebhookToken}</code><button type="button" className="secondary-button compact" onClick={()=>void copyIntegrationValue(metaWebhookToken,"Verification token")}>Copy token</button></div>:<p className="muted small">Generate this token before or after saving your Meta phone credentials. It is shown only once; copy it before leaving this screen.</p>}</div>
          {isAdmin&&<div className="form-actions"><button type="button" className="primary-button" onClick={()=>void generateMetaWebhookToken()} disabled={busy}><ShieldCheck size={15}/>{metaWebhookToken?"Generate replacement token":"Generate verification token"}</button></div>}
          <ol className="setup-steps">
            <li>Open your app in Meta for Developers and select <strong>Webhooks</strong>.</li>
            <li>Choose the WhatsApp Business Account object, then paste the callback URL and verification token above.</li>
            <li>Verify and save the callback, then subscribe to the <code>messages</code> field and <code>message_template_status_update</code> where available.</li>
            <li>After configuring the callback and subscribing to the <code>messages</code> field, verify the connection above. MobiWave will subscribe this Meta app to the saved WhatsApp Business Account automatically.</li>
            <li>Send a WhatsApp message to the connected Cloud API business number and confirm it appears in Inbox.</li>
          </ol>
          <p className="muted small">Webhook verification uses the Meta App Secret saved in this business account's WhatsApp connection. Each client account keeps its own app secret alongside its own access token and webhook verification token.</p>
        </div>

        {tierFeatureAvailable("webhooks") && <details className="panel form-panel" id="integration-customer-webhooks">
          <summary><strong>Advanced: customer event webhooks</strong><span className="muted small"> Send MobiWave events to your own HTTPS endpoints</span></summary>
          <p className="muted small">This is separate from the Meta callback above. Customer webhooks send signed MobiWave events to your server; they do not receive Meta's inbound WhatsApp webhook.</p>
          {isAdmin&&<form className="webhook-create" onSubmit={createWebhook}><div className="form-grid"><div className="field"><label htmlFor="webhook-name">Webhook name</label><input id="webhook-name" value={webhookName} onChange={(e)=>setWebhookName(e.target.value)} required minLength={2} maxLength={120}/></div><div className="field"><label htmlFor="webhook-url">HTTPS endpoint URL</label><input id="webhook-url" type="url" value={webhookUrl} onChange={(e)=>setWebhookUrl(e.target.value)} required placeholder="https://api.yourbusiness.co.ke/hooks/mobiwave"/></div></div><div className="webhook-event-options">{[["message.inbound","Inbound message"],["message.status","Delivery status"],["message.outbound","Outbound message"],["campaign.completed","Campaign completed"],["conversation.updated","Conversation updated"]].map(([value,label])=><label key={value} className="checkbox-line"><input type="checkbox" checked={webhookEvents.includes(value)} onChange={(e)=>setWebhookEvents(current=>e.target.checked?[...current,value]:current.filter(item=>item!==value))}/>{label}</label>)}</div><div className="form-actions"><span className="muted small">HTTPS only · public host required</span><button className="primary-button" disabled={busy}><Plus size={15}/> Add webhook</button></div></form>}
          {newWebhookSecret&&<div className="new-key-box"><strong>Copy your webhook signing secret now</strong><code>{newWebhookSecret}</code><button className="secondary-button" onClick={()=>void copyWebhookSecret()}>Copy secret</button><small>Use this secret to verify X-MobiWave-Signature. It cannot be retrieved again.</small></div>}
          <div className="api-key-list">{webhooks.length===0?<p className="muted small">No customer webhooks configured.</p>:webhooks.map(h=><div className="api-key-row" key={h.id}><div><strong>{h.name}</strong><code>{h.endpoint_url}</code><small>Events: {h.events.join(", ")}</small>{h.last_error&&<small className="error-text">{h.last_error}</small>}{h.last_delivery_at&&<small>Last delivery: {new Date(h.last_delivery_at).toLocaleString()}</small>}</div><Status status={h.enabled?(h.last_status||"active"):"disabled"}/>{isAdmin&&h.enabled&&<button className="secondary-button compact" onClick={()=>void testWebhook(h)} disabled={busy}>Send test</button>}{isAdmin&&<button className="secondary-button compact" onClick={()=>void manageWebhook(h,h.enabled?"disable":"enable")}>{h.enabled?"Disable":"Enable"}</button>}{isAdmin&&<button className="icon-button" onClick={()=>void manageWebhook(h,"delete")} aria-label="Delete webhook"><Trash2 size={15}/></button>}</div>)}</div>
          <div className="section-header"><div><h3>Recent delivery history</h3><p>Latest 50 attempts across this business account.</p></div></div>
          <div className="api-key-list">{webhookDeliveries.length===0?<p className="muted small">No webhook deliveries yet. Use Send test to validate an endpoint.</p>:webhookDeliveries.map(delivery=><div className="api-key-row" key={delivery.id}><div><strong>{delivery.event_type}</strong><small>{new Date(delivery.created_at).toLocaleString()} · Attempt {delivery.attempt_count}{delivery.response_status?" · HTTP "+delivery.response_status:""}</small>{delivery.last_error&&<small className="error-text">{delivery.last_error}</small>}</div><Status status={delivery.status}/>{isAdmin&&["failed","dead"].includes(delivery.status)&&<button className="secondary-button compact" onClick={()=>void retryWebhookDelivery(delivery)} disabled={busy}>Retry</button>}</div>)}</div>
          <div className="muted small">Signatures use HMAC-SHA256 over the exact raw JSON body. Use X-MobiWave-Delivery for idempotency.</div>
        </details>}
      </section>}
      {view === "Developers" && tierFeatureAvailable("api") && <section className="content">
        <PageHeading eyebrow="DEVELOPER WORKSPACE" title="Developers" description="Manage server-side API access and explore the integration reference for this workspace."/>
        <div className="developer-tabs" role="tablist" aria-label="Developer resources">
          <button ref={developerApiTabRef} type="button" role="tab" id="developers-api-tab" aria-selected={developerTab === "api"} aria-controls="developers-api-panel" className={developerTab === "api" ? "developer-tab active" : "developer-tab"} tabIndex={developerTab === "api" ? 0 : -1} onKeyDown={(event) => { if (event.key === "ArrowRight" || event.key === "End") { event.preventDefault(); setDeveloperTab("docs"); developerDocsTabRef.current?.focus(); } }} onClick={() => setDeveloperTab("api")}>API</button>
          <button ref={developerDocsTabRef} type="button" role="tab" id="developers-docs-tab" aria-selected={developerTab === "docs"} aria-controls="developers-docs-panel" className={developerTab === "docs" ? "developer-tab active" : "developer-tab"} tabIndex={developerTab === "docs" ? 0 : -1} onKeyDown={(event) => { if (event.key === "ArrowLeft" || event.key === "Home") { event.preventDefault(); setDeveloperTab("api"); developerApiTabRef.current?.focus(); } }} onClick={() => setDeveloperTab("docs")}>API Docs</button>
        </div>
        {developerTab === "api" ? <div role="tabpanel" id="developers-api-panel" aria-labelledby="developers-api-tab">
          <div className="developer-intro"><div><strong>Workspace API access</strong><p>Use business-account-scoped keys for server-to-server integrations. Keep secrets on your backend, never in browser code or public repositories.</p></div><div className="developer-base-url"><span>API base URL</span><code>{PUBLIC_API_BASE_URL}</code><button type="button" className="secondary-button compact" onClick={() => void copyIntegrationValue(PUBLIC_API_BASE_URL, "API base URL")}>Copy</button></div></div>
                  {tierFeatureAvailable("api") && <div className="panel form-panel" id="integration-api">
          <h2>Developer API</h2><p className="muted small">Use business-account-scoped keys for server-to-server integrations. Never put API keys in browser code or public repositories.</p><p className="muted small">API base URL: <code>{PUBLIC_API_BASE_URL}</code> · Use the API Docs tab for endpoint references and examples.</p>
          {isAdmin&&<form onSubmit={createApiKey} className="api-key-create"><div className="field"><label htmlFor="api-key-name">Integration name</label><input id="api-key-name" value={apiKeyName} onChange={(e)=>setApiKeyName(e.target.value)} required minLength={2} maxLength={120}/></div><div className="field"><label>Permissions</label><div className="webhook-event-options">{[["messages:send","Send messages"],["messages:read","Read messages"],["contacts:read","Read contacts"],["contacts:write","Manage contacts and consent"],["templates:read","Read templates"],["campaigns:read","Read campaigns"],["campaigns:write","Create and control campaigns"]].map(([scope,label])=><label key={scope} className="checkbox-line"><input type="checkbox" checked={apiKeyScopes.includes(scope)} onChange={(e)=>setApiKeyScopes(current=>e.target.checked?[...current,scope]:current.filter(item=>item!==scope))}/>{label}</label>)}</div><small className="muted small">Grant only the permissions this integration needs.</small></div><button className="primary-button" disabled={busy || apiKeyScopes.length===0}><Plus size={15}/> Create API key</button></form>}
          {newApiKey&&<div className="new-key-box"><strong>Copy your new key now</strong><code>{newApiKey}</code>{newApiKeyClientId&&<><small>Client ID</small><code>{newApiKeyClientId}</code></>}<button className="secondary-button" onClick={()=>void copyApiKey()}>Copy key</button><small>The secret will not be shown again. Store it securely on your server.</small></div>}
          <div className="api-key-list">{apiKeys.length===0?<p className="muted small">No API keys created.</p>:apiKeys.map(key=><div className="api-key-row" key={key.id}><div><strong>{key.name}</strong><code>{key.key_prefix}…</code><small>{key.client_id ? key.client_id+" · " : ""}Created {new Date(key.created_at).toLocaleDateString()} · {key.scopes?.length ? "Scopes: "+key.scopes.join(", ")+" · " : ""}{key.last_used_at?"Last used "+new Date(key.last_used_at).toLocaleString():"Not used yet"}{key.expires_at?" · Expires "+new Date(key.expires_at).toLocaleDateString():""}</small></div><Status status={key.revoked_at?"revoked":"active"}/>{isAdmin&&!key.revoked_at&&<button className="secondary-button compact" onClick={()=>void revokeApiKey(key)}>Revoke</button>}</div>)}</div>
          <div className="api-example"><strong>Send an approved template (API v1)</strong><pre>{`POST ${PUBLIC_API_BASE_URL}/messages
Authorization: Bearer YOUR_MOBIWAVE_API_KEY
Idempotency-Key: YOUR_UNIQUE_REQUEST_KEY
Content-Type: application/json
{"to":"+2547XXXXXXXX","type":"template","template":{"name":"approved_template","language":"en","parameters":[]}}`}</pre><small className="muted small">Use the MobiWave endpoint above. Direct Supabase function URLs are not a supported integration surface.</small></div>
        </div>}
        </div> : <div role="tabpanel" id="developers-docs-panel" aria-labelledby="developers-docs-tab" className="developer-docs-panel">
          <div className="developer-docs-toolbar"><div><strong>MobiWave API v1 reference</strong><p>Authentication, endpoints, request examples and delivery behaviour.</p></div><a className="secondary-button compact" href="/api-docs/index.html" target="_blank" rel="noreferrer">Open separately <ArrowUpRight size={13}/></a></div>
          <iframe className="developer-docs-frame" src="/api-docs/index.html" title="MobiWave Developer API documentation" loading="lazy" referrerPolicy="strict-origin-when-cross-origin"/>
        </div>}
      </section>}
      {view === "Profile" && <section className="content"><PageHeading eyebrow="ACCOUNT" title="Your profile" description="Manage your profile name and update your sign-in password."/>
        <div className="account-banner">
          <div className="account-banner-avatar">{(profileName.trim() || user.email || "U").slice(0,1).toUpperCase()}</div>
          <div className="account-banner-copy"><strong>{profileName.trim() || "Workspace member"}</strong><span>{user.email}</span></div>
          <div className="account-banner-meta"><span className="account-role">{activeTenant?.role ?? "Member"}</span><span>{activeTenant?.name ?? "No workspace"}</span></div>
          <button type="button" className="secondary-button compact" onClick={()=>void signOut()}>Sign out</button>
        </div>
        <form className="panel form-panel profile-form" onSubmit={saveProfile}><h2>Personal details</h2><div className="field"><label htmlFor="profile-name">Full name</label><input id="profile-name" value={profileName} onChange={(e)=>setProfileName(e.target.value)} maxLength={120} placeholder="Your name"/></div><div className="field"><label htmlFor="profile-email">Email address</label><input id="profile-email" value={user.email ?? ""} readOnly aria-readonly="true"/><small className="muted small">Your sign-in email is managed by your authentication account.</small></div><div className="field"><label htmlFor="profile-password">New password <span className="muted small">(optional)</span></label><input id="profile-password" type="password" value={newPassword} onChange={(e)=>setNewPassword(e.target.value)} minLength={8} autoComplete="new-password" placeholder="At least 8 characters"/></div><div className="form-actions"><span className="muted small">Leave the password blank to keep it unchanged.</span><button className="primary-button" disabled={busy}>{busy?"Saving…":"Save profile"}</button></div></form><div className="privacy-note"><ShieldCheck size={18}/><div><strong>Account security</strong><p>Use a unique password. Your profile is stored with your authenticated account and does not change workspace permissions.</p></div></div></section>}
      {view === "Billing" && <Suspense fallback={<section className="content"><div className="panel" role="status">Loading billing…</div></section>}><BillingPage tenantId={tenantId as string} role={activeTenant?.role ?? "viewer"} /></Suspense>}
{view === "Team" && <Suspense fallback={<section className="content"><div className="panel" role="status">Loading team…</div></section>}><TeamPage tenantId={tenantId as string} role={activeTenant?.role ?? "viewer"} /></Suspense>}
{view === "Usage" && <Suspense fallback={<section className="content"><div className="panel" role="status">Loading usage…</div></section>}><UsagePage tenantId={tenantId as string} /></Suspense>}
      {view === "Settings" && <section className="content"><PageHeading eyebrow="PREFERENCES" title="Settings" description="Review your business account, plan and account access."/><div className="panel settings-panel"><div className="setting-row"><div className="setting-icon"><Users size={19}/></div><div className="setting-copy"><strong>Active business account</strong><p>{activeTenant?.name ?? "No business account selected"} · Account ID and role are managed by business account membership.</p></div><span className="fixed-setting">{activeTenant?.role ?? "Member"}</span></div>
          <div className="setting-row">
            <div className="setting-icon"><CreditCard size={19}/></div>
            <div className="setting-copy">
              <strong>{tenantPlanLoading ? "Loading plan…" : tenantPlan?.tier?.name ?? "No plan assigned"}</strong>
              <p>{tenantPlanLoading ? "Checking your subscription…" : `${planStateLabel(tenantPlan)}${tenantPlan?.tier ? ` · ${tenantPlan.tier.description || "Plan details"}${tenantPlan.monthly_price_minor !== undefined ? ` · ${new Intl.NumberFormat("en-KE", { style: "currency", currency: tenantPlan.currency ?? "KES", maximumFractionDigits: 2 }).format(tenantPlan.monthly_price_minor / 100)} / month` : ""}` : " · Your platform owner can confirm or update your workspace plan."}`}</p>
              {!tenantPlanLoading && tenantPlan?.can_send === false && <p className="field-hint">Outbound sending and campaigns are paused. Inbound messages remain available, and sending resumes once billing is updated.</p>}
              {tenantPlan?.tier && <>
                <ul className="tenant-plan-highlights">
                  {Object.entries({ inbox: "Shared inbox", contacts: "Contact management", templates: "WhatsApp template management", campaigns: "Campaigns", api: "Developer API", webhooks: "Customer webhooks" }).map(([key, label]) => {
                    const included = tierFeatureAvailable(key as TierFeature);
                    return <li key={key} className={included ? "" : "is-unavailable"}>{label}{included ? " included" : " not included"}</li>;
                  })}
                </ul>
                <p className="tenant-plan-note">{tenantPlan.tier.monthly_message_limit > 0 ? `${new Intl.NumberFormat("en-KE").format(tenantPlan.monthly_messages_used ?? 0)} / ${new Intl.NumberFormat("en-KE").format(tenantPlan.tier.monthly_message_limit)} platform messages used this month` : `${new Intl.NumberFormat("en-KE").format(tenantPlan.monthly_messages_used ?? 0)} platform messages this month · no fixed cap`} · {tenantPlan.tier.max_team_members > 0 ? `Maximum ${tenantPlan.tier.max_team_members} team members` : "No fixed team size cap"}. Meta message charges are separate.</p>
              </>}
            </div>
            <a className="secondary-button compact" href="/pricing">View available plans</a>
          </div>
          <div className="setting-row"><div className="setting-icon"><MessageCircle size={19}/></div><div className="setting-copy"><strong>WhatsApp connection</strong><p>{metaStatus?.enabled ? "Meta Cloud API is enabled for this business account." : "Meta Cloud API is not enabled yet. Open Integrations to configure and verify it."}</p></div><button type="button" className="secondary-button compact" onClick={()=>goTo("Integrations")}>Open integrations</button></div>
          <div className="setting-row"><div className="setting-icon"><Activity size={19}/></div><div className="setting-copy"><strong>Workspace setup checklist</strong><p>Reopen the setup guidance on Overview at any time.</p></div><button type="button" className="secondary-button compact" onClick={() => { try { localStorage.removeItem("mobiwave-wa:onboarding-dismissed:" + tenantId); } catch { /* checklist is reopened for this session */ } window.dispatchEvent(new Event("mobiwave-wa:show-onboarding")); goTo("Overview"); }}>Show checklist</button></div>
          <div className="setting-row"><div className="setting-icon"><Users size={19}/></div><div className="setting-copy"><strong>Team access</strong><p>{teamMembers.length} member(s) can access this business account. Owners and admins can invite teammates.</p></div><button type="button" className="secondary-button compact" onClick={()=>goTo("Team")}>Manage team</button></div>
          <div className="setting-row"><div className="setting-icon"><Zap size={19}/></div><div className="setting-copy"><strong>Messaging readiness</strong><p>{approvedTemplates.length} approved template(s) · {webhooks.filter((webhook)=>webhook.enabled).length} customer webhook(s) enabled.</p></div><button type="button" className="secondary-button compact" onClick={()=>goTo("Campaigns")}>Open campaigns</button></div>
          <div className="setting-row"><div className="setting-icon"><ShieldCheck size={19}/></div><div className="setting-copy"><strong>Customer-service window</strong><p>Free-form replies are allowed inside Meta's 24-hour customer-service window. Outside it, use an approved template.</p></div><span className="fixed-setting">Policy</span></div>
          <div className="setting-row"><div className="setting-icon"><ShieldCheck size={19}/></div><div className="setting-copy"><strong>Business account access</strong><p>Your current role is {activeTenant?.role ?? "Member"}. Administrative actions are restricted to business account owners and admins.</p></div><span className="fixed-setting">{isAdmin?"Admin access":"Member access"}</span></div><div className="setting-row"><div className="setting-icon"><LogOut size={19}/></div><div className="setting-copy"><strong>Sign out</strong><p>End this session on the current browser.</p></div><button type="button" className="secondary-button compact" onClick={()=>void signOut()}>Sign out</button></div></div>
        <div className="privacy-note"><ShieldCheck size={18}/><div><strong>Privacy and data separation</strong><p>Business account data is kept separate. Use Profile to update your account details; administrative actions are restricted by role.</p></div></div></section>}
      {loading&&<div className="loading-bar"><LoaderCircle className="spin" size={14}/> Loading workspace data…</div>}
      {notice&&<div className={"toast"+(noticeIsError?" is-error":"")} role={noticeIsError?"alert":"status"}><div className="toast-icon">{noticeIsError?<X size={15}/>:<Check size={15}/>}</div><span>{notice}</span><button aria-label="Dismiss" onClick={()=>setNotice("")}><X size={15}/></button></div>}
      <footer className="footer"><span>© 2026 MobiWave Innovations Ltd</span><span><span className={metaStatus?.enabled ? "footer-dot is-connected" : "footer-dot"}/> {metaStatus?.enabled?"Meta API connected":"Meta not connected"}</span></footer>
    </main>
    {selectedCampaign && (() => {
      const campaign = selectedCampaign;
      const template = templates.find((item) => item.id === campaign.template_id);
      const preview = campaignPreview(campaign, template);
      const templateApproved = template?.meta_status === "approved";
      const canLaunch = isAdmin && ["draft", "paused", "running"].includes(campaign.status);
      const canCancel = isAdmin && ["draft", "scheduled", "queued", "running", "paused"].includes(campaign.status);
      const queuedRecipients = campaignCounts?.queued ?? 0;
      return (
        <Modal open onClose={() => setSelectedCampaign(null)} labelledBy="campaign-modal-title" className="campaign-modal">
            <div className="modal-head">
              <div className="modal-head-copy">
                <span className="eyebrow"><Zap size={13}/> CAMPAIGN DETAIL</span>
                <h2 id="campaign-modal-title">{campaign.name}</h2>
                <p>{template ? `${template.meta_template_name} · ${template.language_code}` : "Template unavailable"}</p>
              </div>
              <div className="modal-head-actions">
                <Status status={campaign.status}/>
                <button type="button" className="icon-btn" aria-label="Close campaign details" onClick={() => setSelectedCampaign(null)}><X size={17}/></button>
              </div>
            </div>
            {campaignCountsError && <div className="inline-notice" role="alert">{campaignCountsError}</div>}
            <div className="campaign-detail-stats">
              {[
                ["Recipients", campaignCountsLoading ? "…" : String(campaignCounts?.total ?? 0)],
                ["Accepted by Meta", campaignCountsLoading ? "…" : String(campaignCounts?.sent ?? 0)],
                ["Delivered", campaignCountsLoading ? "…" : String(campaignCounts?.delivered ?? 0)],
                ["Read", campaignCountsLoading ? "…" : String(campaignCounts?.read ?? 0)],
                ["Queued", campaignCountsLoading ? "…" : String(campaignCounts?.queued ?? 0)],
                ["Sending", campaignCountsLoading ? "…" : String(campaignCounts?.sending ?? 0)],
                ["Failed", campaignCountsLoading ? "…" : String(campaignCounts?.failed ?? 0)],
                ["Unknown outcome", campaignCountsLoading ? "…" : String(campaignCounts?.unknown ?? 0)],
                ["Skipped", campaignCountsLoading ? "…" : String(campaignCounts?.skipped ?? 0)],
              ].map(([label, value]) => (
                <div className="campaign-detail-stat" key={label}><span>{label}</span><strong>{value}</strong></div>
              ))}
            </div>
            <div className="campaign-detail-section">
              <div className="section-header"><div><h3>Template preview</h3><p>Values stored with this campaign.</p></div></div>
              {preview.length ? preview.map((part, index) => (
                <div className="campaign-preview-part" key={part.label + index}><small>{part.label}</small><p>{part.text}</p></div>
              )) : <p className="muted small">This template has no variable parameters to preview.</p>}
            </div>
            <div className="campaign-detail-section">
              <h3>Pre-launch safety</h3>
              <div className="campaign-safety-list">
                <div className={templateApproved ? "safety-row done" : "safety-row blocked"}>
                  <span className="safety-mark">{templateApproved ? <Check size={13}/> : <X size={13}/>}</span>
                  <div><strong>Meta-approved template</strong><small>{templateApproved ? "Approved and ready to send." : "This template is not approved for sending."}</small></div>
                </div>
                <div className="safety-row done"><span className="safety-mark"><Check size={13}/></span><div><strong>Consent re-checked at send</strong><small>Opted-out contacts are skipped and never sent to.</small></div></div>
                <div className="safety-row done"><span className="safety-mark"><Check size={13}/></span><div><strong>Batch capped at 10</strong><small>Each launch claims and sends at most ten recipients.</small></div></div>
                <div className="safety-row done"><span className="safety-mark"><Check size={13}/></span><div><strong>Unknown outcomes held</strong><small>Unconfirmed sends stay in review and are never retried automatically.</small></div></div>
              </div>
            </div>
            {campaignCounts && (campaignCounts.failed > 0 || campaignCounts.unknown > 0) && (
              <div className="campaign-detail-section">
                <div className="section-header">
                  <div>
                    <h3>Recipients needing review</h3>
                    <p>Review the outcome in WhatsApp before re-queueing. MobiWave does not retry unknown results.</p>
                  </div>
                </div>
                {campaignFailures.length ? (
                  <div className="failure-list">
                    {campaignFailures.map((failure) => (
                      <div className="failure-row" key={failure.id}>
                        <div className="failure-who">
                          <strong>{failure.contacts?.display_name || failure.contacts?.phone_e164 || "Contact"}</strong>
                          <small>{failure.contacts?.phone_e164}</small>
                        </div>
                        <div className="failure-why">
                          <span className="failure-code">{failure.error_code || "unknown_outcome"}</span>
                          <small>{failure.error_detail || "The outcome was not confirmed."}</small>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="inline-notice" role="status">This campaign has {campaignCounts.failed + campaignCounts.unknown} recipient(s) that failed or have an uncertain outcome. Check WhatsApp before re-queueing.</div>
                )}
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setSelectedCampaign(null)}>Close</button>
              {isAdmin && campaign.status === "running" && <button type="button" className="secondary-button" onClick={() => void controlCampaign(campaign.id, "pause")} disabled={busy}>Pause campaign</button>}
              {canCancel && <button type="button" className="secondary-button btn-danger" onClick={() => void controlCampaign(campaign.id, "cancel")} disabled={busy}>Cancel campaign</button>}
              {canLaunch && (
                <>
                  {!campaignCountsLoading && campaignCounts && queuedRecipients === 0 && <span className="modal-action-hint">No recipients are currently queued.</span>}
                  <button type="button" className="primary-button" onClick={() => void launchCampaign(campaign.id)} disabled={busy || campaignCountsLoading || campaignCountsError !== "" || queuedRecipients === 0}>{campaign.status === "running" ? "Continue batch" : "Send next batch"} <ArrowUpRight size={14}/></button>
                </>
              )}
            </div>
        </Modal>
      );
    })()}
    {confirmElement}
  </div>;
}
