import { expect, test, type Page, type Route } from "@playwright/test";

const user = {
  id: "e2e-platform-user",
  aud: "authenticated",
  role: "authenticated",
  email: "owner@mobiwave.co.ke",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { full_name: "Platform Owner" },
  created_at: "2026-01-01T00:00:00.000Z",
};

const clientMembership = [{
  tenant_id: "client-2",
  role: "admin",
  tenants: { id: "client-2", name: "Bluewave Logistics", slug: "bluewave-logistics" },
}];

const platformTenants = [
  {
    tenant_id: "client-1",
    name: "Acme Retail",
    slug: "acme-retail",
    created_at: "2026-09-12T09:00:00.000Z",
    member_count: 4,
    contact_count: 128,
    open_conversation_count: 6,
    campaign_count: 3,
    approved_template_count: 5,
    message_count_30d: 412,
    last_message_at: "2026-11-02T08:00:00.000Z",
    whatsapp_connected: true,
    whatsapp_verified: true,
    display_phone_number: "+254700111222",
    is_member: false,
  },
  {
    tenant_id: "client-2",
    name: "Bluewave Logistics",
    slug: "bluewave-logistics",
    created_at: "2026-10-03T11:00:00.000Z",
    member_count: 2,
    contact_count: 44,
    open_conversation_count: 1,
    campaign_count: 1,
    approved_template_count: 2,
    message_count_30d: 96,
    last_message_at: "2026-11-01T15:30:00.000Z",
    whatsapp_connected: false,
    whatsapp_verified: true,
    display_phone_number: "+254711333444",
    is_member: true,
  },
];

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "apikey, authorization, content-type, x-client-info, prefer, accept, range, content-range",
      "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "access-control-expose-headers": "content-range",
      "content-range": "0-0/1",
    },
    body: JSON.stringify(body),
  });
}

async function mockPlatformBackend(
  page: Page,
  options: { platformRole?: string | null; memberships?: typeof clientMembership; tenants?: typeof platformTenants } = {},
) {
  const platformRole = options.platformRole === undefined ? "owner" : options.platformRole;
  const memberships = options.memberships ?? [];
  const tenants = options.tenants ?? platformTenants.map((tenant) => ({ ...tenant, is_member: memberships.some((membership) => membership.tenant_id === tenant.tenant_id) }));
  let mockCompanyName = "Acme Retail";
  let mockBillingExempt = false;
  let mockDemo = false;
  const mockAdminAudit: Array<{ action: string; created_at: string }> = [];

  await page.route("**/auth/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS") return json(route, {}, 200);
    if (url.pathname.endsWith("/token")) {
      const now = Math.floor(Date.now() / 1000);
      return json(route, {
        access_token: "e2e-platform-access-token",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: now + 3600,
        refresh_token: "e2e-platform-refresh-token",
        user,
      });
    }
    if (url.pathname.endsWith("/user")) return json(route, user);
    return json(route, {});
  });

  await page.route("**/rest/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === "OPTIONS") return json(route, {}, 200);
    if (path.includes("/rpc/platform_tenant_overview")) return json(route, tenants);
    if (path.includes("/rpc/platform_tenant_detail")) return json(route, {
      tenant: { id: "client-1", name: "Acme Retail", slug: "acme-retail", created_at: "2026-09-12T09:00:00.000Z", company_name: mockCompanyName, business_type: "business", country_code: "KE", website: "https://acme.test", contact_phone: "+254700111222" },
      admin: { billing_exempt: mockBillingExempt, is_demo: mockDemo },
      admin_audit: mockAdminAudit,
      counts: { members: 4, contacts: 128, opted_in: 120, open_conversations: 6, campaigns: 3, approved_templates: 5, messages_30d: 412, outcome_unknown_30d: 0, last_message_at: "2026-11-02T08:00:00.000Z" },
      integration: { connected: true, verified: true, enabled: true, display_phone_number: "+254700111222", verified_name: "Acme Retail", last_error_code: null, last_health_check_at: "2026-11-02T08:00:00.000Z", messaging_limit_tier: "Tier 1", quality_rating: "GREEN" },
      delivery_health: { queued: 0, failed: 0, dead: 0, oldest_pending_at: null },
      meta_events: { pending: 0, dead_letter: 0 },
      alerts: [],
      recent_deliveries: [],
      plan: { status: "active", tier_name: "Basic", currency: "KES", monthly_price_minor: 300000, starts_on: "2026-09-12", ends_on: null },
      billing: { open_invoices: 0, outstanding_minor: 0, paid_minor: 300000 },
      mpesa: { configured: false, environment: null, recent: [] },
    });
    if (path.includes("/rpc/platform_update_tenant_profile")) {
      const payload = request.postDataJSON() as { p_company_name?: string | null };
      mockCompanyName = payload.p_company_name || "";
      mockAdminAudit.unshift({ action: "tenant_profile_updated", created_at: new Date().toISOString() });
      return json(route, "client-1");
    }
    if (path.includes("/rpc/platform_set_billing_exemption")) {
      const payload = request.postDataJSON() as { p_exempt?: boolean };
      mockBillingExempt = Boolean(payload.p_exempt);
      mockAdminAudit.unshift({ action: "set_billing_exemption", created_at: new Date().toISOString() });
      return json(route, null);
    }
    if (path.includes("/rpc/platform_set_tenant_demo")) {
      const payload = request.postDataJSON() as { p_is_demo?: boolean };
      mockDemo = Boolean(payload.p_is_demo);
      mockAdminAudit.unshift({ action: "tenant_demo_designation_updated", created_at: new Date().toISOString() });
      return json(route, null);
    }
    if (path.includes("/rpc/platform_billing_data")) return json(route, {
      tiers: [{ id: "tier-basic", name: "Basic", description: "Basic plan", currency: "KES", monthly_price_minor: 300000, setup_fee_minor: 500000, optional_setup_fee_minor: 0, active: true, slug: "basic", is_public: true, display_order: 1, featured: false, feature_highlights: [], feature_flags: { inbox: true, contacts: true, templates: true, campaigns: true, api: true, webhooks: false, ai: false, automations: false }, max_team_members: 1, monthly_message_limit: 10000, monthly_ai_request_limit: 0 }],
      customers: [{ tenant_id: "client-1", name: "Acme Retail", slug: "acme-retail", billing_name: "Acme Retail", billing_email: "billing@acme.test", registration_email: "owner@acme.test", billing_reference: "", billing_address: "", notes: "", tier_id: "tier-basic", tier_name: "Basic", subscription_status: "active", currency: "KES", monthly_price_minor: 300000, starts_on: "2026-09-12", invoice_count: 0, outstanding_minor: 0, paid_minor: 300000 }],
      invoices: [],
    });
    const table = path.split("/").pop() ?? "";
    if (table === "platform_admins") return json(route, platformRole ? [{ role: platformRole }] : []);
    if (table === "tenant_members") return json(route, memberships);
    if (table === "tenants") return json(route, memberships.map((membership) => membership.tenants));
    if (table === "meta_integrations") return json(route, {
      tenant_id: "client-2",
      phone_number_id: "e2e-phone-id",
      waba_id: "e2e-waba-id",
      display_phone_number: "+254711333444",
      verified: true,
      enabled: true,
      verified_name: "Bluewave Logistics",
    });
    return json(route, []);
  });

  await page.route("**/functions/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "OPTIONS") return json(route, {}, 200);
    if (path.endsWith("/team-members")) return json(route, { members: [] });
    if (path.endsWith("/notification-center")) return json(route, { notifications: [], unread_count: 0 });
    return json(route, {});
  });
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(user.email);
  await page.getByRole("textbox", { name: "Password" }).fill("e2e-password-123");
  await page.getByRole("button", { name: /sign in securely/i }).click();
}

async function signInToClientWorkspace(page: Page) {
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.locator(".page-crumbs").getByText("Bluewave Logistics")).toBeVisible();
}

test("platform owner sees a separate client-workspace console instead of the client dashboard", async ({ page }) => {
  await mockPlatformBackend(page);
  await signIn(page);

  await expect(page.getByRole("heading", { name: "Client workspaces", exact: true })).toBeVisible();
  await expect(page.locator(".platform-sidebar")).toBeVisible();
  await expect(page.locator("#primary-navigation")).toHaveCount(0);
  await expect(page.getByText("Acme Retail", { exact: true })).toBeVisible();
  await expect(page.getByText("Bluewave Logistics", { exact: true })).toBeVisible();
  await expect(page.getByText("1 of 2 client workspaces have a verified, enabled WhatsApp connection.")).toBeVisible();

  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Acme Retail", exact: true })).toBeVisible();
  await expect(page.getByText("This platform account is not a member of this workspace.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Open client workspace/ })).toHaveCount(0);
});

test("platform owner can navigate tenant details and open the matching billing editor", async ({ page }) => {
  await mockPlatformBackend(page);
  let savedAgreementStartDate = "";
  await page.route("**/rest/v1/rpc/platform_billing_save_customer", async (route) => {
    const payload = route.request().postDataJSON() as { p_starts_on?: string };
    savedAgreementStartDate = payload.p_starts_on ?? "";
    await json(route, "client-1");
  });
  await signIn(page);

  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  const overviewTab = page.getByRole("tab", { name: "Overview" });
  await expect(overviewTab).toBeVisible();
  await expect(overviewTab).toHaveAttribute("aria-controls", "platform-detail-panel");
  await expect(page.getByRole("tabpanel")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace overview" })).toBeVisible();
  await overviewTab.focus();
  await page.keyboard.press("ArrowRight");
  const integrationsTab = page.getByRole("tab", { name: "Integrations" });
  await expect(integrationsTab).toHaveAttribute("aria-selected", "true");
  await expect(integrationsTab).toBeFocused();

  await integrationsTab.click();
  await expect(page.getByRole("heading", { name: "Integration and delivery" })).toBeVisible();

  await page.getByRole("tab", { name: "Billing" }).click();
  await expect(page.getByRole("heading", { name: "Plan and billing" })).toBeVisible();

  await page.getByRole("button", { name: /Manage billing & plan/ }).click();
  await expect(page.getByRole("heading", { name: "Billing & accounts", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Acme Retail", exact: true })).toBeVisible();
  await expect(page.getByLabel("Legal / billing name *")).toHaveValue("Acme Retail");
  await expect(page.getByLabel("Agreement start date")).toHaveValue("2026-09-12");
  await page.getByLabel("Agreement status").selectOption("paused");
  await page.getByRole("button", { name: "Save client" }).click();
  await expect.poll(() => savedAgreementStartDate).toBe("2026-09-12");
});

test("billing editor persists agreement date changes while preserving the current plan and status", async ({ page }) => {
  await mockPlatformBackend(page);
  let savedCustomerPayload: { p_starts_on?: string; p_tier_id?: string | null; p_subscription_status?: string | null } | null = null;
  await page.route("**/rest/v1/rpc/platform_billing_save_customer", async (route) => {
    savedCustomerPayload = route.request().postDataJSON() as typeof savedCustomerPayload;
    await json(route, "client-1");
  });
  await signIn(page);

  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Billing" }).click();
  await page.getByRole("button", { name: /Manage billing & plan/ }).click();
  await expect(page.getByLabel("Agreement start date")).toHaveValue("2026-09-12");

  await page.getByLabel("Agreement start date").fill("2026-09-15");
  await page.getByRole("button", { name: "Save client" }).click();

  await expect.poll(() => savedCustomerPayload?.p_starts_on).toBe("2026-09-15");
  await expect.poll(() => savedCustomerPayload?.p_tier_id).toBe("tier-basic");
  await expect.poll(() => savedCustomerPayload?.p_subscription_status).toBe("active");
});

test("platform owner can edit tenant company profile and audited account designations", async ({ page }) => {
  await mockPlatformBackend(page);
  await signIn(page);

  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Company profile" }).click();
  await expect(page.getByRole("heading", { name: "Company profile" })).toBeVisible();
  await page.getByLabel("Legal / company name").fill("Acme Holdings Ltd");
  await page.getByRole("button", { name: "Save company profile" }).click();
  await expect(page.getByRole("status").getByText("Company profile saved.")).toBeVisible();

  await page.getByRole("tab", { name: "Administration" }).click();
  await page.getByRole("button", { name: "Grant exemption" }).click();
  await expect(page.getByRole("heading", { name: "Change billing exemption?" })).toBeVisible();
  await page.getByRole("button", { name: "Confirm change" }).click();
  await expect(page.getByText("MobiWave subscription invoices are exempt for this workspace.")).toBeVisible();
  await page.getByRole("button", { name: "Mark as demo" }).click();
  await expect(page.getByRole("heading", { name: "Change demo designation?" })).toBeVisible();
  await page.getByRole("button", { name: "Confirm change" }).click();
  await expect(page.getByText("This workspace is designated as a demo account.")).toBeVisible();

  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(page.getByText("Administrative audit history")).toBeVisible();
  await expect(page.getByText("tenant profile updated")).toBeVisible();
  await expect(page.getByText("tenant demo designation updated")).toBeVisible();
  await expect(page.getByText("set billing exemption")).toBeVisible();
});

test("tenant details confirm before discarding unsaved company profile edits", async ({ page }) => {
  await mockPlatformBackend(page);
  await signIn(page);

  const opener = page.getByRole("button", { name: "Open workspace Acme Retail" });
  await opener.click();
  await page.getByRole("tab", { name: "Company profile" }).click();
  const companyName = page.getByLabel("Legal / company name");
  await expect(page.getByRole("button", { name: "Save company profile" })).toBeDisabled();
  await expect(page.getByRole("status").getByText("No unsaved changes.")).toBeVisible();
  await companyName.fill("Acme Changes Not Saved");
  await expect(page.getByRole("status").getByText("Unsaved changes: Company name")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save company profile" })).toBeEnabled();

  await page.getByRole("button", { name: "Close workspace details" }).click();
  await expect(page.getByRole("heading", { name: "Discard company profile changes?" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(companyName).toHaveValue("Acme Changes Not Saved");

  await page.getByRole("button", { name: "Close workspace details" }).click();
  await page.getByRole("button", { name: "Continue editing" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(companyName).toHaveValue("Acme Changes Not Saved");

  await page.getByRole("button", { name: "Close workspace details" }).click();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("tier editor protects unsaved plan and entitlement changes", async ({ page }) => {
  await mockPlatformBackend(page);
  await signIn(page);
  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Billing" }).click();
  await page.getByRole("button", { name: /Manage billing & plan/ }).click();
  // The workspace deep-link opens its billing account editor first. Close it
  // before navigating the billing catalog behind it.
  await page.getByRole("button", { name: "Close client account" }).click();
  await page.getByRole("tab", { name: "Tiers" }).click();
  await page.getByRole("button", { name: "New tier" }).click();

  const planName = page.getByLabel("Plan name *");
  await planName.fill("Unsaved plan");
  await page.getByRole("button", { name: "Close tier editor" }).click();
  await expect(page.getByRole("heading", { name: "Discard tier changes?" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(planName).toHaveValue("Unsaved plan");

  await page.getByRole("button", { name: "Close tier editor" }).click();
  await page.getByRole("button", { name: "Continue editing" }).click();
  await expect(planName).toHaveValue("Unsaved plan");
  await page.getByRole("button", { name: "Close tier editor" }).click();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("payment entry protects changed details until explicitly discarded", async ({ page }) => {
  await mockPlatformBackend(page);
  let paymentRequests = 0;
  await page.route("**/rest/v1/rpc/platform_billing_data_with_agreement_dates", async (route) => json(route, {
    tiers: [],
    customers: [{ tenant_id: "client-1", name: "Acme Retail", slug: "acme-retail", billing_name: "Acme Retail", billing_email: "billing@acme.test", registration_email: "owner@acme.test", billing_reference: "", billing_address: "", notes: "", tier_id: null, tier_name: null, subscription_status: null, currency: "KES", monthly_price_minor: null, starts_on: null, invoice_count: 1, outstanding_minor: 300000, paid_minor: 0 }],
    invoices: [{ id: "invoice-1", invoice_number: "MW-2026-0001", tenant_id: "client-1", tenant_name_snapshot: "Acme Retail", customer_name: "Acme Retail", billing_name_snapshot: "Acme Retail", billing_email_snapshot: "billing@acme.test", billing_reference_snapshot: "", billing_address_snapshot: "", currency: "KES", subtotal_minor: 300000, due_on: "2026-12-31", status: "issued", notes: "", issued_at: "2026-12-01T10:00:00.000Z", paid_minor: 0, items: [], payments: [] }],
  }));
  await page.route("**/rest/v1/rpc/platform_billing_record_payment", async (route) => {
    paymentRequests += 1;
    await json(route, "payment-1");
  });

  await signIn(page);
  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Billing" }).click();
  await page.getByRole("button", { name: /Manage billing & plan/ }).click();
  // The workspace deep-link opens its billing account editor first. Close it
  // before navigating the invoice list behind it.
  await page.getByRole("button", { name: "Close client account" }).click();
  await page.getByRole("tab", { name: "Invoices" }).click();
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByLabel("Amount received *")).toHaveValue("3000.00");
  await page.getByLabel("Payment method *").selectOption("bank_transfer");
  await page.getByLabel("Receipt / transaction reference").fill("E2E-REF");

  await page.getByRole("button", { name: "Close payment entry" }).click();
  await expect(page.getByRole("heading", { name: "Discard payment entry?" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByLabel("Payment method *")).toHaveValue("bank_transfer");
  await expect(page.getByLabel("Receipt / transaction reference")).toHaveValue("E2E-REF");

  await page.getByRole("button", { name: "Close payment entry" }).click();
  await page.getByRole("button", { name: "Continue editing" }).click();
  await expect(page.getByLabel("Receipt / transaction reference")).toHaveValue("E2E-REF");
  await page.getByRole("button", { name: "Close payment entry" }).click();
  await page.getByRole("button", { name: "Discard entry" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(paymentRequests).toBe(0);
});

test("opening a client workspace preserves unsaved tenant profile edits until confirmed", async ({ page }) => {
  await mockPlatformBackend(page, { memberships: clientMembership });
  await signInToClientWorkspace(page);
  const menu = page.getByRole("button", { name: "Open navigation" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: /Platform console/ }).click();
  await expect(page.getByRole("heading", { name: "Client workspaces", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open workspace Bluewave Logistics" }).click();
  await page.getByRole("tab", { name: "Company profile" }).click();
  await page.getByLabel("Legal / company name").fill("Unsaved Bluewave Name");

  const openClient = page.getByRole("link", { name: /Open client workspace/ });
  await openClient.click();
  await expect(page.getByRole("heading", { name: "Discard company profile changes?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/dashboard\?tenant=client-2/);
  await expect(page.getByLabel("Legal / company name")).toHaveValue("Unsaved Bluewave Name");

  await openClient.click();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(/\/dashboard\?tenant=client-2/);
});

test("platform owner with a client membership can switch into that client workspace", async ({ page }) => {
  await mockPlatformBackend(page, { memberships: clientMembership });
  await signInToClientWorkspace(page);

  const menu = page.getByRole("button", { name: "Open navigation" });
  if (await menu.isVisible()) await menu.click();
  await expect(page.getByRole("link", { name: /Platform console/ })).toBeVisible();
  await page.getByRole("link", { name: /Platform console/ }).click();

  await expect(page.getByRole("heading", { name: "Client workspaces", exact: true })).toBeVisible();
  await expect(page.locator(".platform-sidebar")).toBeVisible();
  await expect(page.getByRole("link", { name: /Client workspace/ }).first()).toBeVisible();

  await page.getByRole("button", { name: "Open workspace Bluewave Logistics" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("You are a member of this workspace.")).toBeVisible();
  await page.getByRole("link", { name: /Open client workspace/ }).click();

  await expect(page).toHaveURL(/\/dashboard\?tenant=client-2/);
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.locator(".page-crumbs").getByText("Bluewave Logistics")).toBeVisible();
});

test("support platform staff cannot access owner-only tenant administration or billing controls", async ({ page }) => {
  await mockPlatformBackend(page, { platformRole: "support" });
  await signIn(page);

  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Integrations" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Activity" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Company profile" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Billing" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Administration" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Manage billing & plan/ })).toHaveCount(0);
});

test("client users receive a 403 when they try to open the platform console", async ({ page }) => {
  await mockPlatformBackend(page, { platformRole: null, memberships: clientMembership });
  await signInToClientWorkspace(page);

  await page.goto("/admin");
  await expect(page.getByText("Platform access only", { exact: true })).toBeVisible();
  await expect(page.getByText(/403/)).toBeVisible();
  await expect(page.locator(".platform-sidebar")).toHaveCount(0);
});

test("client dashboard locks tier-restricted navigation when plan lookup fails", async ({ page }) => {
  await mockPlatformBackend(page, { platformRole: null, memberships: clientMembership });
  await page.route("**/rest/v1/rpc/platform_tenant_plan", async (route) => {
    await json(route, { message: "Plan service unavailable" }, 503);
  });
  await signInToClientWorkspace(page);

  const campaigns = page.locator("#primary-navigation").getByRole("button", { name: "Campaigns" });
  await expect(campaigns).toHaveAttribute("aria-disabled", "true");
  await expect(campaigns).toHaveAttribute("title", /plan access could not be verified/i);
});

test("platform owner can reset member passwords and remove only workspace access", async ({ page }) => {
  await mockPlatformBackend(page);
  const actions: Array<{ action: string; tenant_id: string; user_id?: string }> = [];
  let members = [
    { user_id: "22222222-2222-4222-8222-222222222222", role: "admin", name: "Sarah Wanjiku", email: "sarah@acme.test", created_at: "2026-10-01T10:00:00.000Z", last_sign_in_at: "2026-12-04T10:00:00.000Z", pending: false },
    { user_id: "11111111-1111-4111-8111-111111111111", role: "owner", name: "Acme Owner", email: "owner@acme.test", created_at: "2026-09-12T09:00:00.000Z", last_sign_in_at: null, pending: false },
  ];
  await page.route("**/functions/v1/platform-client-management", async (route) => {
    const payload = route.request().postDataJSON() as { action: string; tenant_id: string; user_id?: string };
    actions.push(payload);
    if (payload.action === "list_members") return json(route, { ok: true, members, total: members.length });
    if (payload.action === "remove_member") {
      members = members.filter((member) => member.user_id !== payload.user_id);
      return json(route, { ok: true, user_id: payload.user_id, message: "Workspace access removed." });
    }
    if (payload.action === "request_password_reset") return json(route, { ok: true, message: "Password-reset email requested." });
    return json(route, { error: "Unsupported action." }, 400);
  });

  await signIn(page);
  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Members" }).click();
  const sarah = page.locator(".platform-member-row").filter({ hasText: "Sarah Wanjiku" });
  await expect(sarah).toBeVisible();
  const owner = page.locator(".platform-member-row").filter({ hasText: "Acme Owner" });
  await expect(owner.getByRole("button", { name: "Remove" })).toBeDisabled();
  await expect(owner.getByRole("combobox")).toBeDisabled();

  await sarah.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Send password-reset email?" })).toBeVisible();
  await page.getByRole("button", { name: "Send reset email" }).click();
  await expect(page.getByRole("status").getByText("Password-reset email requested.")).toBeVisible();

  await sarah.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Remove workspace access?" })).toBeVisible();
  await page.getByRole("button", { name: "Remove access" }).click();
  await expect(page.locator(".platform-member-row").filter({ hasText: "Sarah Wanjiku" })).toHaveCount(0);
  expect(actions.map((item) => item.action)).toContain("request_password_reset");
  expect(actions.map((item) => item.action)).toContain("remove_member");
  expect(actions.every((item) => item.tenant_id === "client-1")).toBe(true);
});

test("late tenant profile refresh cannot replace the newly selected workspace", async ({ page }) => {
  await mockPlatformBackend(page);
  let releaseProfileSave!: () => void;
  const profileSaveGate = new Promise<void>((resolve) => { releaseProfileSave = resolve; });
  let profileSaveStarted!: () => void;
  const profileSaveStartedGate = new Promise<void>((resolve) => { profileSaveStarted = resolve; });

  await page.route("**/rest/v1/rpc/platform_update_tenant_profile", async (route) => {
    profileSaveStarted();
    await profileSaveGate;
    await json(route, "client-1");
  });
  await page.route("**/rest/v1/rpc/platform_tenant_detail", async (route) => {
    const payload = route.request().postDataJSON() as { p_tenant_id?: string };
    const isBluewave = payload.p_tenant_id === "client-2";
    await json(route, {
      tenant: {
        id: payload.p_tenant_id,
        name: isBluewave ? "Bluewave Workspace Details" : "Acme Retail",
        slug: isBluewave ? "bluewave-logistics" : "acme-retail",
        created_at: "2026-10-03T11:00:00.000Z",
        company_name: null, business_type: "business", country_code: "KE",
        website: null, contact_phone: null,
      },
      admin: { billing_exempt: false, is_demo: false },
      admin_audit: [],
      counts: { members: 2, contacts: 44, opted_in: 40, open_conversations: 1, campaigns: 1, approved_templates: 2, messages_30d: 96, outcome_unknown_30d: 0, last_message_at: null },
      integration: { connected: false, verified: false, enabled: false, display_phone_number: null, verified_name: null, last_error_code: null, last_health_check_at: null, messaging_limit_tier: null, quality_rating: null },
      delivery_health: { queued: 0, failed: 0, dead: 0, oldest_pending_at: null },
      meta_events: { pending: 0, dead_letter: 0 }, alerts: [], recent_deliveries: [],
      plan: { status: "active", tier_name: "Basic", currency: "KES", monthly_price_minor: 300000, starts_on: "2026-10-03", ends_on: null },
      billing: { open_invoices: 0, outstanding_minor: 0, paid_minor: 0 },
      mpesa: { configured: false, environment: null, recent: [] },
    });
  });

  await signIn(page);
  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Company profile" }).click();
  await page.getByLabel("Legal / company name").fill("Acme Updated Ltd");
  await page.getByRole("button", { name: "Save company profile" }).click();
  await profileSaveStartedGate;

  const closeDetails = page.getByRole("button", { name: "Close workspace details" });
  await expect(closeDetails).toBeDisabled();

  releaseProfileSave();
  await expect(page.getByRole("status").getByText("Company profile saved.")).toBeVisible();
  await expect(closeDetails).toBeEnabled();
  await closeDetails.click();
  await page.getByRole("button", { name: "Open workspace Bluewave Logistics" }).click();
  await expect(page.getByText("Bluewave Workspace Details", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Company profile" }).click();
  await expect(page.getByRole("heading", { name: "Bluewave Logistics", exact: true })).toBeVisible();
});


test("tenant detail dialog restores page scrolling and focus lifecycle when closed", async ({ page }) => {
  await mockPlatformBackend(page);
  await signIn(page);

  const opener = page.getByRole("button", { name: "Open workspace Acme Retail" });
  await opener.focus();
  await opener.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(() => page.locator("body").evaluate((body) => getComputedStyle(body).overflow)).toBe("hidden");

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => page.locator("body").evaluate((body) => body.style.overflow)).toBe("");
  await expect(opener).toBeFocused();
});


test("nested discard confirmation keeps focus inside the topmost billing dialog", async ({ page }) => {
  await mockPlatformBackend(page);
  await signIn(page);

  await page.getByRole("button", { name: "Open workspace Acme Retail" }).click();
  await page.getByRole("tab", { name: "Billing" }).click();
  await page.getByRole("button", { name: /Manage billing & plan/ }).click();
  await expect(page.getByRole("heading", { name: "Acme Retail", exact: true })).toBeVisible();

  await page.getByLabel("Legal / billing name *").fill("Acme Edited Ltd");
  await page.getByRole("button", { name: "Close client account" }).click();

  await expect(page.getByRole("heading", { name: "Discard unsaved changes?" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByLabel("Legal / billing name *")).toHaveValue("Acme Edited Ltd");

  await page.getByRole("button", { name: "Close client account" }).click();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
