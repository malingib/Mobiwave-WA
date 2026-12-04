import { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { ArrowUpRight, Inbox, MessageCircle, X } from "lucide-react";
import { Status, WidgetCard } from "../components/ui";

type Conversation = { id: string; status: string; unread?: boolean; last_message_at?: string; contacts?: { display_name?: string; phone_e164: string } };
type MetaStatus = { enabled?: boolean; verified?: boolean; display_phone_number?: string; phone_number_id?: string } | null;

export type DailyMessagePoint = { date: string; label: string; inbound: number; outbound: number };
export type OverviewMetrics = {
  contacts: { total: number; opted_in: number; opted_out: number };
  conversations: { total: number; open: number; pending: number; resolved: number; unread: number };
  unfinished_campaigns: number;
  approved_templates: number;
};

const AXIS = "var(--color-text-faint)";
const GRID = "var(--color-hairline)";

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-hairline-strong bg-surface px-3 py-2 text-xs shadow-raised">
      {label && <p className="mb-1 font-semibold text-text">{label}</p>}
      {payload.map((entry: any) => (
        <p key={entry.dataKey} className="flex items-center gap-2 text-text-muted">
          <span className="h-2 w-2 rounded-full" style={{ background: entry.color }} />
          <span>{entry.name}</span>
          <strong className="ml-auto pl-3 font-semibold text-text">{Number(entry.value).toLocaleString()}</strong>
        </p>
      ))}
    </div>
  );
}

export default function Overview({
  conversations,
  dailyMessages,
  metrics,
  metricsError,
  metricsLoading = false,
  metaStatus,
  tenantId,
  onNavigate,
  onOpenConversation,
}: {
  conversations: Conversation[];
  dailyMessages: DailyMessagePoint[];
  metrics: OverviewMetrics | null;
  metricsError: string;
  metricsLoading?: boolean;
  metaStatus: MetaStatus;
  tenantId: string;
  onNavigate: (view: string) => void;
  onOpenConversation: (conversationId: string) => void;
}) {
  const [range, setRange] = useState<7 | 14>(14);
  const onboardingDismissKey = "mobiwave-wa:onboarding-dismissed:" + tenantId;
  const [showOnboarding, setShowOnboarding] = useState(() => {
    try { return localStorage.getItem(onboardingDismissKey) !== "true"; }
    catch { return true; }
  });

  useEffect(() => {
    try { setShowOnboarding(localStorage.getItem(onboardingDismissKey) !== "true"); }
    catch { setShowOnboarding(true); }
  }, [onboardingDismissKey]);

  const visibleMessages = useMemo(() => dailyMessages.slice(-range), [dailyMessages, range]);
  const totals = useMemo(() => visibleMessages.reduce(
    (result, day) => ({ inbound: result.inbound + day.inbound, outbound: result.outbound + day.outbound }),
    { inbound: 0, outbound: 0 },
  ), [visibleMessages]);
  const recent = useMemo(() => conversations.slice(0, 6), [conversations]);
  const contactTotal = metrics?.contacts.total ?? 0;
  const conversationTotal = metrics?.conversations.total ?? 0;
  const whatsappConnected = Boolean(metaStatus?.enabled && metaStatus?.verified);
  const approvedTemplates = metrics?.approved_templates ?? 0;
  const optedIn = metrics?.contacts.opted_in ?? 0;
  const messageTotal = totals.inbound + totals.outbound;

  const setupSteps = [
    { done: whatsappConnected, label: "WhatsApp number", detail: metaStatus?.display_phone_number || "Connect an official Meta Cloud API number", view: "Integrations", action: "Connect" },
    { done: approvedTemplates > 0, label: "Approved templates", detail: approvedTemplates.toLocaleString() + " approved", view: "Templates", action: "Review" },
    { done: contactTotal > 0, label: "Contacts", detail: contactTotal.toLocaleString() + " saved · " + optedIn.toLocaleString() + " opted in", view: "Contacts", action: "Add contacts" },
  ];
  const remainingSteps = setupSteps.filter((step) => !step.done);
  const metricsStatusText = metricsError || (metricsLoading
    ? "Loading workspace metrics…"
    : "Workspace metrics are unavailable for this plan.");

  return (
    <div className="overview-page flex flex-col gap-6">
      <header className="overview-intro flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="eyebrow">Workspace</span>
          <h1>Overview</h1>
          <p>WhatsApp activity and the work that needs your attention.</p>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={() => onNavigate("Inbox")}>
          Open inbox <ArrowUpRight size={14} />
        </button>
      </header>

      {metrics && remainingSteps.length > 0 && showOnboarding && (
        <section className="border-y border-hairline-strong py-3" aria-label="Workspace setup">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-text">Finish setting up your workspace</p>
              <p className="mt-0.5 text-xs text-text-muted">Complete these essentials before launching campaigns.</p>
            </div>
            <button
              type="button"
              className="icon-btn -mr-2 -mt-1"
              onClick={() => {
                setShowOnboarding(false);
                try { localStorage.setItem(onboardingDismissKey, "true"); } catch { /* session-only dismissal */ }
              }}
              aria-label="Dismiss setup checklist"
            >
              <X size={16} />
            </button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {remainingSteps.map((step) => (
              <div key={step.label} className="flex min-w-0 items-center gap-3 py-1">
                <span className="h-1.5 w-1.5 flex-none rounded-full bg-warning" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-text">{step.label}</p>
                  <p className="truncate text-xs text-text-muted">{step.detail}</p>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate(step.view)}>{step.action}</button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-hairline-strong py-4 sm:grid-cols-4" aria-label="Workspace metrics">
        <div>
          <p className="text-xs font-medium text-text-muted">Messages · {range} days</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-text tabular-nums">{metrics ? messageTotal.toLocaleString() : "—"}</p>
          <p className="mt-1 text-xs text-text-faint">{metrics ? totals.inbound.toLocaleString() + " in · " + totals.outbound.toLocaleString() + " out" : metricsStatusText}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-text-muted">Open conversations</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-text tabular-nums">{metrics ? metrics.conversations.open.toLocaleString() : "—"}</p>
          <p className="mt-1 text-xs text-text-faint">{metrics ? metrics.conversations.pending.toLocaleString() + " pending" : metricsStatusText}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-text-muted">Opted-in contacts</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-text tabular-nums">{metrics ? optedIn.toLocaleString() : "—"}</p>
          <p className="mt-1 text-xs text-text-faint">{metrics ? "Of " + contactTotal.toLocaleString() + " saved contacts" : metricsStatusText}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-text-muted">Active campaigns</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-text tabular-nums">{metrics ? metrics.unfinished_campaigns.toLocaleString() : "—"}</p>
          <p className="mt-1 text-xs text-text-faint">{metrics ? "Draft, scheduled or running" : metricsStatusText}</p>
        </div>
      </section>

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,1fr)]">
        <WidgetCard
          title="Message activity"
          subtitle="Inbound and outbound messages"
          action={
            <div className="flex items-center gap-1 rounded-md border border-hairline-strong p-0.5" role="group" aria-label="Message chart range">
              {([7, 14] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={range === value}
                  onClick={() => setRange(value)}
                  className={"rounded px-2.5 py-1 text-xs font-medium " + (range === value ? "bg-raised text-text" : "text-text-muted hover:text-text")}
                >
                  {value} days
                </button>
              ))}
            </div>
          }
        >
          {!metrics ? (
            <div className="flex h-64 items-center justify-center text-sm text-text-muted">{metricsStatusText}</div>
          ) : messageTotal === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-center">
              <MessageCircle size={20} className="text-text-faint" />
              <p className="text-sm font-medium text-text">No messages in this period</p>
              <p className="max-w-xs text-xs text-text-muted">Activity will appear here when messages are exchanged.</p>
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={visibleMessages} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: AXIS, fontSize: 11 }} dy={8} />
                  <YAxis tickLine={false} axisLine={false} tick={{ fill: AXIS, fontSize: 11 }} allowDecimals={false} width={44} />
                  <Tooltip content={<ChartTooltip />} cursor={{ stroke: GRID }} />
                  <Line type="monotone" dataKey="inbound" name="Inbound" stroke="var(--color-brand-600)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                  <Line type="monotone" dataKey="outbound" name="Outbound" stroke="var(--color-wa-500)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-hairline pt-3 text-xs text-text-muted">
            <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-brand-600" />Inbound</span>
            <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-wa-500" />Outbound</span>
            <span className="ml-auto text-text-faint">{messageTotal.toLocaleString()} total</span>
          </div>
        </WidgetCard>

        <WidgetCard
          title="Recent conversations"
          subtitle={conversationTotal.toLocaleString() + " conversations in this workspace"}
          action={<button className="btn btn-ghost btn-sm" onClick={() => onNavigate("Inbox")}>View inbox <ArrowUpRight size={14} /></button>}
        >
          {recent.length === 0 ? (
            <div className="flex min-h-64 flex-col items-center justify-center gap-2 text-center">
              <Inbox size={20} className="text-text-faint" />
              <p className="text-sm font-medium text-text">No conversations yet</p>
              <p className="max-w-xs text-xs text-text-muted">New messages from your contacts will appear here.</p>
            </div>
          ) : (
            <div className="-mx-5">
              {recent.map((conversation) => (
                <button
                  key={conversation.id}
                  type="button"
                  className="group flex w-full min-w-0 items-center gap-3 border-b border-hairline px-5 py-3 text-left last:border-0 hover:bg-raised/70"
                  onClick={() => onOpenConversation(conversation.id)}
                >
                  <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-raised text-xs font-semibold text-text-muted">
                    {(conversation.contacts?.display_name || conversation.contacts?.phone_e164 || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate text-sm font-medium text-text">{conversation.contacts?.display_name || conversation.contacts?.phone_e164 || "Unknown contact"}</strong>
                    <span className="mt-0.5 block truncate text-xs text-text-muted">{conversation.contacts?.phone_e164 || "No phone number"}</span>
                  </span>
                  <span className="flex flex-none flex-col items-end gap-1">
                    <Status status={conversation.status} />
                    <span className="text-[11px] text-text-faint">{conversation.last_message_at ? new Date(conversation.last_message_at).toLocaleDateString() : "No messages"}</span>
                  </span>
                  <ArrowUpRight size={14} className="flex-none text-text-faint transition-colors group-hover:text-text" />
                </button>
              ))}
            </div>
          )}
        </WidgetCard>
      </div>

      {metrics && (
        <section className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
          <div>
            <p className="text-sm font-semibold text-text">Messaging setup</p>
            <p className="mt-0.5 text-xs text-text-muted">Three essentials for compliant campaign sending.</p>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <span className={"inline-flex items-center gap-2 text-xs " + (whatsappConnected ? "text-success" : "text-text-muted")}>
              <span className={"h-1.5 w-1.5 rounded-full " + (whatsappConnected ? "bg-success" : "bg-ink-300")} />
              WhatsApp {whatsappConnected ? "connected" : "not connected"}
            </span>
            <span className={"inline-flex items-center gap-2 text-xs " + (approvedTemplates > 0 ? "text-success" : "text-text-muted")}>
              <span className={"h-1.5 w-1.5 rounded-full " + (approvedTemplates > 0 ? "bg-success" : "bg-ink-300")} />
              Templates {approvedTemplates > 0 ? "approved" : "not approved"}
            </span>
            <span className={"inline-flex items-center gap-2 text-xs " + (optedIn > 0 ? "text-success" : "text-text-muted")}>
              <span className={"h-1.5 w-1.5 rounded-full " + (optedIn > 0 ? "bg-success" : "bg-ink-300")} />
              Audience {optedIn > 0 ? "ready" : "not ready"}
            </span>
          </div>
        </section>
      )}
    </div>
  );
}
