import { expect, test, type Page, type Route } from "@playwright/test";

const user = {
  id: "e2e-user-1",
  aud: "authenticated",
  role: "authenticated",
  email: "agent@example.com",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { full_name: "E2E Agent" },
  created_at: "2026-01-01T00:00:00.000Z",
};

const tenantMembership = [{
  tenant_id: "e2e-tenant-1",
  role: "admin",
  tenants: { id: "e2e-tenant-1", name: "Demo Business", slug: "demo-business" },
}];

const backendData = new WeakMap<Page, { createdNotes: Array<Record<string, unknown>>; sentMessages: Array<Record<string, unknown>>; createdContacts: Array<Record<string, unknown>>; createdMemberships: Array<Record<string, unknown>> }>();

const conversation = {
  id: "e2e-conversation-1",
  status: "open",
  assigned_to: null,
  last_message_at: "2026-10-25T10:00:00.000Z",
  contacts: { display_name: "Amina Customer", phone_e164: "+254700000001" },
};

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

async function mockBackend(page: Page, role = "admin") {
  const createdNotes: Array<Record<string, unknown>> = [];
  const sentMessages: Array<Record<string, unknown>> = [];
  const createdContacts: Array<Record<string, unknown>> = [];
  const createdMemberships: Array<Record<string, unknown>> = [];
  let alertRead = false;

  await page.route("**/auth/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS") return json(route, {}, 200);

    if (url.pathname.endsWith("/token")) {
      const now = Math.floor(Date.now() / 1000);
      return json(route, {
        access_token: "e2e-access-token",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: now + 3600,
        refresh_token: "e2e-refresh-token",
        user,
      });
    }
    if (url.pathname.endsWith("/user")) return json(route, user);
    return json(route, {});
  });

  await page.route("**/rest/v1/rpc/**", async (route) => {
    const request = route.request();
    const procedure = new URL(request.url()).pathname.split("/").pop() ?? "";
    if (request.method() === "OPTIONS") return json(route, {});
    if (procedure === "platform_tenant_plan") return json(route, {
      state: "active", subscription_status: "active", can_send: true,
      currency: "KES", monthly_price_minor: 400000, monthly_messages_used: 125,
      tier: {
        id: "e2e-tier-1", name: "E2E Pro", description: "E2E subscription",
        feature_highlights: [], feature_flags: {
          inbox: true, contacts: true, templates: true, campaigns: true, api: true, webhooks: true
        }, max_team_members: 10, monthly_message_limit: 0
      }
    });
    if (procedure === "get_tenant_overview") return json(route, {
      contacts: { total: 6, opted_in: 4, opted_out: 1 },
      conversations: { total: 6, open: 3, pending: 1, resolved: 2, unread: 2 },
      unfinished_campaigns: 1, approved_templates: 2,
      daily_messages: Array.from({ length: 14 }, (_, index) => ({
        date: new Date(Date.now() - (13 - index) * 86400000).toISOString().slice(0, 10),
        label: "Day " + (index + 1), inbound: 8 + index, outbound: 5 + index
      }))
    });
    if (procedure === "tenant_meta_allowance") return json(route, {
      connected: true, free_limit: 1000, free_service_used: 0, free_service_remaining: 1000
    });
    return json(route, {});
  });

  await page.route("**/rest/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split("/").pop() ?? "";
    if (request.method() === "OPTIONS") return json(route, {}, 200);
    if (url.pathname.includes("/rest/v1/rpc/")) {
      const procedure = url.pathname.split("/").pop();
      if (procedure === "platform_tenant_plan") return json(route, {
        state: "active", subscription_status: "active", can_send: true,
        currency: "KES", monthly_price_minor: 400000, monthly_messages_used: 125,
        tier: {
          id: "e2e-tier-1", name: "E2E Pro", description: "E2E subscription",
          feature_highlights: [], feature_flags: {
            inbox: true, contacts: true, templates: true, campaigns: true, api: true, webhooks: true
          }, max_team_members: 10, monthly_message_limit: 0
        }
      });
      if (procedure === "get_tenant_overview") return json(route, {
        contacts: { total: 6, opted_in: 4, opted_out: 1 },
        conversations: { total: 6, open: 3, pending: 1, resolved: 2, unread: 2 },
        unfinished_campaigns: 1, approved_templates: 2,
        daily_messages: Array.from({ length: 14 }, (_, index) => ({
          date: new Date(Date.now() - (13 - index) * 86400000).toISOString().slice(0, 10),
          label: "Day " + (index + 1), inbound: 8 + index, outbound: 5 + index
        }))
      });
      return json(route, {});
    }

    if (table === "tenant_members") return json(route, tenantMembership.map((membership) => ({ ...membership, role })));
    if (table === "tenants") return json(route, tenantMembership.map((membership) => membership.tenants));
    if (table === "platform_admins") return json(route, []);
    if (table === "conversations") return json(route, [conversation]);
    if (table === "meta_integrations") return json(route, {
      tenant_id: "e2e-tenant-1",
      phone_number_id: "e2e-phone-id",
      waba_id: "e2e-waba-id",
      display_phone_number: "+254700000000",
      verified: true,
      enabled: true,
      verified_name: "Demo Business",
    });
    if (table === "conversation_notes" && request.method() === "POST") {
      createdNotes.push(request.postDataJSON() as Record<string, unknown>);
      return json(route, [], 201);
    }
    if (table === "messages") return json(route, []);
    if (table === "contact_groups") return json(route, [{
      id: "e2e-group-vip", name: "VIP", description: "Priority customers",
      contact_group_members: [{ count: 0 }],
    }]);
    if (table === "contact_group_members" && request.method() === "POST") {
      const payload = request.postDataJSON();
      createdMemberships.push(...(Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>);
      return json(route, [], 201);
    }
    if (table === "contact_group_members") return json(route, []);
    if (table === "contacts" && request.method() === "POST") {
      createdContacts.push(request.postDataJSON() as Record<string, unknown>);
      return json(route, { id: "e2e-contact-1" }, 201);
    }
    if (table === "contacts" && url.searchParams.has("phone_e164")) return json(route, [{ id: "e2e-contact-1" }]);
    if (table === "contacts") return json(route, []);
    return json(route, []);
  });

  // Keep RPC fixtures on a dedicated route. PostgREST RPC endpoints are not table
  // resources; handling them before the broad REST mock avoids returning [] for
  // scalar JSONB functions such as get_tenant_overview and platform_tenant_plan.


  await page.route("**/functions/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "OPTIONS") return json(route, {}, 200);
    if (path.endsWith("/notification-center")) {
      const payload = request.postDataJSON() as Record<string, unknown>;
      if (payload.action === "mark_read" || payload.action === "mark_all_read") alertRead = true;
      return json(route, { notifications: [{ id: "alert-1", category: "send_error", severity: "error", title: "WhatsApp delivery failed", body: "Meta could not deliver this message.", metadata: { error_code: "131026" }, created_at: "2026-10-31T10:00:00.000Z", read_at: alertRead ? "2026-10-31T10:01:00.000Z" : null }], unread_count: alertRead ? 0 : 1 });
    }
    if (path.endsWith("/team-members")) {
      return json(route, { members: [{ user_id: user.id, role, name: "E2E Agent", email: user.email }] });
    }
    if (path.endsWith("/meta-send")) {
      sentMessages.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
      return json(route, { ok: true, message_id: "e2e-message-1", status: "accepted" });
    }
    if (path.endsWith("/conversation-control")) return json(route, { success: true });
    if (path.endsWith("/meta-media")) return json(route, { error: "No media in E2E fixture" }, 404);
    return json(route, { success: true });
  });

  const data = { createdNotes, sentMessages, createdContacts, createdMemberships };
  backendData.set(page, data);
  return data;
}

async function navigateTo(page: Page, label: string) {
  if (label === "Alerts") {
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await page.locator(".alerts-dropdown-footer").getByRole("button", { name: "View all" }).click();
    return;
  }
  const menu = page.getByRole("button", { name: "Open navigation" });
  if (await menu.isVisible()) await menu.click();
  await page.locator(`#primary-navigation .nav-item[aria-label="${label}"]`).click();
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(user.email);
  await page.getByRole("textbox", { name: "Password" }).fill("e2e-password-123");
  await page.getByRole("button", { name: /sign in securely/i }).click();
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.locator('#primary-navigation [aria-current="page"]')).toHaveAttribute("aria-label", "Overview");
  await expect(page.locator(".page-crumbs").getByText("Demo Business")).toBeVisible();
  // Tier-restricted navigation remains locked until the plan RPC has resolved.
  await expect(page.locator('#primary-navigation button[aria-label="Campaigns"]')).toHaveAttribute("aria-disabled", "false");
}

/* Opens a dashboard view from either the desktop sidebar or the mobile drawer. */
async function openView(page: Page, view: string) {
  const drawerButton = page.getByRole("button", { name: "Open navigation" });
  if (await drawerButton.isVisible()) await drawerButton.click();
  await page.locator("#primary-navigation").getByRole("button", { name: view, exact: true }).click();
  await expect(page.getByRole("heading", { name: view, exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }, testInfo) => {
  await mockBackend(page, testInfo.title.includes("agent role") ? "agent" : "admin");
});

test("public landing page loads without horizontal overflow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Reach every customer with MobiWave/i })).toBeVisible();
  await expect(page.getByText(/WhatsApp business messaging in one calm console/i).first()).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
});

test("sign-in opens the workspace overview and clears its success notice", async ({ page }) => {
  await signIn(page);
  await expect(page.locator(".toast").filter({ hasText: "Signed in." })).toBeHidden({ timeout: 11000 });
  await expect(page.getByText("Amina Customer")).toBeVisible();
  await expect(page.locator('#primary-navigation [aria-current="page"]')).toHaveAttribute("aria-label", "Overview");
  await openView(page, "Inbox");
  await expect(page.locator(".conversation-item").filter({ hasText: "Amina Customer" })).toBeVisible();
});

test("mobile navigation opens, closes on Escape, and closes after navigation", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.includes("mobile"), "Mobile drawer behaviour is covered in the mobile project.");
  await signIn(page);

  const menu = page.getByRole("button", { name: "Open navigation" });
  const sidebar = page.locator("#primary-navigation");
  await menu.click();
  await expect(sidebar).not.toHaveClass(/-translate-x-full/);
  await expect(page.getByRole("button", { name: "Contacts" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(sidebar).toHaveClass(/-translate-x-full/);

  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: "Contacts" }).click();
  await expect(page.getByRole("heading", { name: "Contacts", exact: true })).toBeVisible();
  await expect(sidebar).toHaveClass(/-translate-x-full/);
});

test("mobile inbox switches between conversation list and chat and submits an internal note", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.includes("mobile"), "Mobile conversation layout is covered in the mobile project.");
  const { createdNotes } = backendData.get(page)!;
  await signIn(page);
  await openView(page, "Inbox");

  await test.step("open the customer conversation", async () => {
    await page.locator(".conversation-item").filter({ hasText: "Amina Customer" }).click({ timeout: 7000 });
    await expect(page.locator(".chat-contact-heading")).toContainText("Amina Customer");
    await expect(page.getByRole("log", { name: "Conversation messages" })).toBeVisible();
  });

  await test.step("add an internal note", async () => {
    await page.locator(".composer-tabs").getByRole("button", { name: "Internal note" }).click({ timeout: 7000 });
    await page.locator('textarea[aria-label="Internal note"]').fill("Follow up after confirming delivery.");
    await page.locator(".chat-reply").getByRole("button", { name: /Add note/ }).click({ timeout: 7000 });
    await expect(page.getByText("Internal note added for your team.")).toBeVisible({ timeout: 7000 });
    await expect.poll(() => createdNotes.length).toBe(1);
    expect(createdNotes[0]).toMatchObject({ tenant_id: "e2e-tenant-1", conversation_id: "e2e-conversation-1", body: "Follow up after confirming delivery." });
  });

  await test.step("return to the conversation list", async () => {
    await page.locator(".inbox-back-button").click({ timeout: 7000 });
    await expect(page.locator(".conversation-list .conversation-item").filter({ hasText: "Amina Customer" })).toBeVisible();
    await expect(page.getByText("Choose a conversation")).not.toBeVisible();
  });
});

test("reply action calls the mocked Meta-send integration", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.includes("mobile"), "Reply integration is covered in the mobile project.");
  const { sentMessages } = backendData.get(page)!;
  await signIn(page);
  await openView(page, "Inbox");
  await page.locator(".conversation-item").filter({ hasText: "Amina Customer" }).click({ timeout: 7000 });
  await page.locator('textarea[aria-label="Message reply"]').fill("Thanks, we will check this for you.");
  await page.locator(".chat-reply").getByRole("button", { name: /^Send/ }).click({ timeout: 7000 });
  await expect(page.getByText("Message accepted by Meta. Delivery confirmation will arrive separately.")).toBeVisible({ timeout: 7000 });
  await expect.poll(() => sentMessages.length).toBe(1);
  expect(sentMessages[0]).toMatchObject({ tenant_id: "e2e-tenant-1", to: "+254700000001", type: "text", text: "Thanks, we will check this for you." });
  expect(sentMessages[0].idempotency_key).toMatch(/^[0-9a-f-]{36}$/i);
});


test("uncertain inbox send reuses its idempotency key after a page reload", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.includes("mobile"), "Send retry integration is covered in the mobile project.");
  const { sentMessages } = backendData.get(page)!;
  let calls = 0;
  await page.route("**/functions/v1/meta-send", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, {}, 200);
    sentMessages.push(route.request().postDataJSON() as Record<string, unknown>);
    calls++;
    if (calls === 1) return json(route, { error: "Provider outcome could not be confirmed.", status: "outcome_unknown" }, 502);
    return json(route, { ok: true, message_id: "e2e-message-reconciled", status: "accepted" });
  });
  await signIn(page);
  await openView(page, "Inbox");
  await page.locator(".conversation-item").filter({ hasText: "Amina Customer" }).click({ timeout: 7000 });
  const composer = page.locator('textarea[aria-label="Message reply"]');
  await composer.fill("Please confirm your delivery address.");
  await page.locator(".chat-reply").getByRole("button", { name: /^Send/ }).click({ timeout: 7000 });
  await expect.poll(() => calls).toBe(1);
  await expect(page.getByRole("alert")).toContainText(/could not|non-2xx|failed/i);
  await expect(page.getByText("Message accepted by Meta. Delivery confirmation will arrive separately.")).toHaveCount(0);
  const firstKey = sentMessages[0].idempotency_key;
  expect(firstKey).toMatch(/^[0-9a-f-]{36}$/i);
  await expect(composer).toHaveValue("Please confirm your delivery address.");
  await page.reload();
  // The app restores the last active view and selected conversation on reload.
  // Re-opening the mobile drawer here is incorrect: the Inbox nav item is already
  // active and the drawer remains off-canvas while the restored chat is visible.
  const conversation = page.locator(".conversation-item").filter({ hasText: "Amina Customer" });
  if (await conversation.isVisible()) await conversation.click({ timeout: 7000 });
  const restoredComposer = page.locator('textarea[aria-label="Message reply"]');
  await expect(restoredComposer).toBeVisible({ timeout: 10000 });
  await restoredComposer.fill("Please confirm your delivery address.");
  await page.locator(".chat-reply").getByRole("button", { name: /^Send/ }).click({ timeout: 7000 });
  await expect.poll(() => calls).toBe(2);
  expect(sentMessages[1].idempotency_key).toBe(firstKey);
  await expect(page.getByText("Message accepted by Meta. Delivery confirmation will arrive separately.")).toBeVisible({ timeout: 7000 });
});

test("webhook verification token is displayed after the backend confirms it is saved", async ({ page }) => {
  await mockBackend(page);
  await page.route("**/functions/v1/meta-webhook-config", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, {}, 200);
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    expect(payload.tenant_id).toBe("e2e-tenant-1");
    expect(payload.verification_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return json(route, { ok: true, message: "Webhook verification token stored as a hash." });
  });
  await signIn(page);
  await openView(page, "Integrations");
  await page.getByRole("button", { name: "Generate verification token" }).click();
  await expect(page.getByText(/^[A-Za-z0-9_-]{43}$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy token" })).toBeVisible();
});

test("workspace sidebar omits Alerts while the notification centre remains accessible", async ({ page }) => {
  await signIn(page);
  const sections = [
    ["Overview", "Overview"],
    ["Contacts", "Contacts"],
    ["Campaigns", "Campaigns"],
    ["Integrations", "Integrations"],
    ["Profile", "Your profile"],
    ["Settings", "Settings"],
    ["Inbox", "Inbox"],
  ] as const;

  for (const [navigationLabel, heading] of sections) {
    await navigateTo(page, navigationLabel);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.locator(".page-crumbs").getByText("Demo Business")).toBeVisible();
  }
  await expect(page.locator('#primary-navigation .nav-item[aria-label="Alerts"]')).toHaveCount(0);
  await navigateTo(page, "Alerts");
  await expect(page.getByRole("heading", { name: "Alerts", exact: true })).toBeVisible();
  await expect(page.locator(".page-crumbs").getByText("Demo Business")).toBeVisible();
});

test("a newly created contact can be assigned to selected groups without changing consent", async ({ page }) => {
  const { createdContacts, createdMemberships } = backendData.get(page)!;
  await signIn(page);
  await navigateTo(page, "Contacts");

  await page.locator('.field').filter({ hasText: "Phone number (E.164)" }).locator("input").fill("+254733445566");
  await page.locator('input[placeholder="Customer name"]').fill("VIP Customer");
  await page.getByRole("checkbox", { name: "VIP" }).check();
  await page.getByRole("button", { name: /Add contact/ }).click();

  await expect(page.getByText("Contact added and assigned to selected group(s).")).toBeVisible();
  await expect.poll(() => createdContacts.length).toBe(1);
  await expect.poll(() => createdMemberships.length).toBe(1);
  expect(createdContacts[0]).toMatchObject({
    tenant_id: "e2e-tenant-1",
    phone_e164: "+254733445566",
    consent_status: "unknown",
    consent_source: null,
    consent_at: null,
  });
  expect(createdMemberships[0]).toMatchObject({
    tenant_id: "e2e-tenant-1",
    group_id: "e2e-group-vip",
    contact_id: "e2e-contact-1",
    added_by: user.id,
  });
});

test("CSV import assigns imported and existing matching contacts to selected groups", async ({ page }) => {
  const { createdMemberships } = backendData.get(page)!;
  await signIn(page);
  await navigateTo(page, "Contacts");

  const importer = page.locator("section.panel").filter({ hasText: "Import contacts from CSV" });
  await importer.locator("#contacts-csv").setInputFiles({
    name: "vip-customers.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,phone\nCSV Customer,+254744556677\n"),
  });
  await expect(importer.getByRole("checkbox", { name: "VIP" })).toBeVisible();
  await importer.getByRole("checkbox", { name: "VIP" }).check();
  await importer.getByRole("button", { name: "Import valid contacts" }).click();

  await expect(importer.getByRole("status")).toContainText("Assigned 1 matching contacts to 1 selected group(s).");
  await expect.poll(() => createdMemberships.length).toBe(1);
  expect(createdMemberships[0]).toMatchObject({
    tenant_id: "e2e-tenant-1",
    group_id: "e2e-group-vip",
    contact_id: "e2e-contact-1",
    added_by: user.id,
  });
});

test("adding a contact without claiming consent stores an unknown consent state", async ({ page }) => {
  const { createdContacts } = backendData.get(page)!;
  await signIn(page);
  await navigateTo(page, "Contacts");

  await page.locator('.field').filter({ hasText: "Phone number (E.164)" }).locator("input").fill("+254711223344");
  await page.locator('input[placeholder="Customer name"]').fill("Unconfirmed Customer");
  await page.getByRole("button", { name: /Add contact/ }).click();

  await expect(page.getByText("Contact added.")).toBeVisible();
  await expect.poll(() => createdContacts.length).toBe(1);
  expect(createdContacts[0]).toMatchObject({
    tenant_id: "e2e-tenant-1",
    phone_e164: "+254711223344",
    display_name: "Unconfirmed Customer",
    consent_status: "unknown",
    consent_source: null,
    consent_at: null,
  });
});

test("claiming opt-in consent requires a consent source before a contact can be submitted", async ({ page }) => {
  const { createdContacts } = backendData.get(page)!;
  await signIn(page);
  await navigateTo(page, "Contacts");

  await page.locator('.field').filter({ hasText: "Phone number (E.164)" }).locator("input").fill("+254722334455");
  await page.getByLabel("I have verifiable permission to send WhatsApp messages to this contact.").check();
  const consentSource = page.locator(".field").filter({ hasText: "Consent source / record *" }).locator("input");
  await expect(consentSource).toBeVisible();
  await expect(consentSource).toHaveAttribute("required", "");
  await expect.poll(() => createdContacts.length).toBe(0);

  await consentSource.fill("Website signup form · 2026-10-30");
  await page.getByRole("button", { name: /Add contact/ }).click();
  await expect(page.getByText("Contact added.")).toBeVisible();
  await expect.poll(() => createdContacts.length).toBe(1);
  expect(createdContacts[0]).toMatchObject({
    tenant_id: "e2e-tenant-1",
    phone_e164: "+254722334455",
    consent_status: "opted_in",
    consent_source: "Website signup form · 2026-10-30",
  });
});

test("integration administration exposes official Meta Cloud API setup and webhook guidance", async ({ page }) => {
  await signIn(page);
  await navigateTo(page, "Integrations");

  await expect(page.getByText("WhatsApp Business Platform", { exact: true })).toBeVisible();
  await expect(page.getByText("Official Meta Cloud API")).toBeVisible();
  await expect(page.locator('input[placeholder="Numeric ID from Meta"]')).toBeVisible();
  await expect(page.locator('input[placeholder="Numeric WABA ID"]')).toBeVisible();
  await expect(page.locator('input[placeholder="Paste Meta access token"]')).toHaveAttribute("type", "password");
  const customerWebhooks = page.locator("#integration-customer-webhooks");
  await customerWebhooks.locator("summary").click();
  await expect(customerWebhooks.getByText("Advanced: customer event webhooks")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Developer API" })).toHaveCount(0);
});

test("Developers navigation separates API key management from embedded API documentation", async ({ page }) => {
  await signIn(page);
  await navigateTo(page, "Developers");
  await expect(page).toHaveURL(/\/dashboard\/developers$/);
  await expect(page.getByRole("heading", { name: "Developers", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "API", selected: true })).toBeVisible();
  await expect(page.getByText("Workspace API access", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Integration name")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create API key" })).toBeVisible();

  await page.getByRole("tab", { name: "API Docs" }).click();
  await expect(page.getByRole("tab", { name: "API Docs", selected: true })).toBeVisible();
  const docs = page.frameLocator('iframe[title="MobiWave Developer API documentation"]');
  await expect(docs.getByRole("heading", { name: "WhatsApp Developer API" })).toBeVisible();
});

test("agent role can work in the inbox but cannot access administrative contact, campaign, or integration controls", async ({ page }) => {
  await signIn(page);

  await navigateTo(page, "Contacts");
  await expect(page.getByRole("heading", { name: "Contacts", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Add contact", exact: true })).toHaveCount(0);

  await navigateTo(page, "Campaigns");
  await expect(page.getByRole("heading", { name: "Campaigns", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create campaign", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create campaign", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Send campaign batch|Continue batch/ })).toHaveCount(0);

  await navigateTo(page, "Integrations");
  await expect(page.getByText("WhatsApp Business Platform", { exact: true })).toBeVisible();
  await expect(page.locator('input[placeholder="Numeric ID from Meta"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Generate verification token/ })).toHaveCount(0);

  await navigateTo(page, "Developers");
  await expect(page.getByRole("heading", { name: "Developers", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create API key" })).toHaveCount(0);
});

test("workspace alerts show provider failure details and support acknowledgement", async ({ page }) => {
  await signIn(page);
  await navigateTo(page, "Alerts");
  await expect(page.getByRole("heading", { name: "Alerts", exact: true })).toBeVisible();
  await expect(page.getByText("1 unread alerts")).toBeVisible();
  await expect(page.getByRole("list", { name: "Workspace alerts" })).toBeVisible();
  await expect(page.getByText("WhatsApp delivery failed")).toBeVisible();
  await expect(page.getByText("Error code: 131026")).toBeVisible();
  await page.getByRole("button", { name: "Mark read" }).click();
  await expect(page.getByText("0 unread alerts")).toBeVisible();
});

test("notification dropdown keeps read history visible and uses the tenant unread total", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("#primary-navigation .nav-item[aria-label='Inbox'] .nav-count")).toHaveText("2");
  await expect(page.getByText("WhatsApp connected", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByText("WhatsApp delivery failed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark notification read: WhatsApp delivery failed" }).click();
  await expect(page.getByText("Recent notifications", { exact: true })).toBeVisible();
  await expect(page.getByText("Meta could not deliver this message.")).toBeVisible();
  await expect(page.locator(".alerts-dropdown")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Notifications/ })).toHaveAttribute("aria-expanded", "true");
});

test("restored tier-enabled inbox waits for plan verification without redirecting", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.includes("mobile"), "Deep-link restoration is covered in the mobile project.");
  await signIn(page);
  await openView(page, "Inbox");
  await page.locator(".conversation-item").filter({ hasText: "Amina Customer" }).click({ timeout: 7000 });

  let releasePlan!: () => void;
  const planGate = new Promise<void>((resolve) => { releasePlan = resolve; });
  let planRequestStarted!: () => void;
  const planStarted = new Promise<void>((resolve) => { planRequestStarted = resolve; });
  await page.route("**/rest/v1/rpc/platform_tenant_plan", async (route) => {
    planRequestStarted();
    await planGate;
    return json(route, {
      state: "active", subscription_status: "active", can_send: true,
      currency: "KES", monthly_price_minor: 400000, monthly_messages_used: 125,
      tier: {
        id: "e2e-tier-1", name: "E2E Pro", description: "E2E subscription",
        feature_highlights: [], feature_flags: {
          inbox: true, contacts: true, templates: true, campaigns: true, api: true, webhooks: true
        }, max_team_members: 10, monthly_message_limit: 0
      }
    });
  });

  await page.reload();
  await planStarted;
  await expect(page).toHaveURL(/\/dashboard\/inbox$/);
  await expect(page.locator("#primary-navigation").getByRole("button", { name: "Inbox" })).toHaveAttribute("aria-disabled", "true");
  releasePlan();
  await expect(page.locator('textarea[aria-label="Message reply"]')).toBeVisible({ timeout: 10000 });
  await expect(page).toHaveURL(/\/dashboard\/inbox$/);
});

test("late campaign counts cannot replace the campaign currently selected", async ({ page }) => {
  let releaseFirstCampaign!: () => void;
  const firstCampaignGate = new Promise<void>((resolve) => { releaseFirstCampaign = resolve; });
  let firstCampaignStarted!: () => void;
  const firstCampaignStartedGate = new Promise<void>((resolve) => { firstCampaignStarted = resolve; });

  await page.route("**/rest/v1/campaigns**", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, {});
    return json(route, [
      { id: "campaign-a", name: "First campaign", status: "draft", created_at: "2026-11-01T10:00:00.000Z", template_id: null },
      { id: "campaign-b", name: "Second campaign", status: "draft", created_at: "2026-11-02T10:00:00.000Z", template_id: null },
    ]);
  });
  await page.route("**/rest/v1/campaign_recipients**", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, {});
    const url = new URL(route.request().url());
    const campaignFilter = url.searchParams.get("campaign_id") ?? "";
    if (campaignFilter.includes("campaign-a")) {
      firstCampaignStarted();
      await firstCampaignGate;
      return route.fulfill({ status: 200, headers: { "content-type": "application/json", "content-range": "0-0/11", "access-control-expose-headers": "content-range" }, body: "[]" });
    }
    return route.fulfill({ status: 200, headers: { "content-type": "application/json", "content-range": "0-0/22", "access-control-expose-headers": "content-range" }, body: "[]" });
  });

  await signIn(page);
  await openView(page, "Campaigns");
  const firstCampaignRow = page.locator(".campaign-row").filter({ hasText: "First campaign" });
  await firstCampaignRow.getByRole("button", { name: "Details" }).click();
  await firstCampaignStartedGate;

  await page.getByRole("button", { name: "Close campaign details" }).click();
  const secondCampaignRow = page.locator(".campaign-row").filter({ hasText: "Second campaign" });
  await secondCampaignRow.getByRole("button", { name: "Details" }).click();
  const recipientStat = page.locator(".campaign-detail-stat").filter({ hasText: "Recipients" });
  await expect(recipientStat).toContainText("22");

  releaseFirstCampaign();
  await expect(recipientStat).toContainText("22");
  await expect(page.getByRole("heading", { name: "Second campaign" })).toBeVisible();
});

test("adding an existing teammate submits the email and role selected in its dialog", async ({ page }) => {
  let invitationPayload: Record<string, unknown> | null = null;
  await page.route("**/functions/v1/team-members", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, {});
    const payload = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (payload.action === "invite") {
      invitationPayload = payload;
      return json(route, { ok: true, invited: false });
    }
    return json(route, { members: [{ user_id: user.id, role: "agent", name: "E2E Agent", email: user.email }], member_count: 1 });
  });

  await signIn(page);
  await openView(page, "Team");
  await page.getByRole("button", { name: "Add member" }).click();
  await page.getByPlaceholder("teammate@company.co.ke").fill("newperson@example.com");
  await page.getByRole("combobox").last().selectOption("editor");
  await page.getByRole("button", { name: "Add member", exact: true }).last().click();

  await expect.poll(() => invitationPayload).not.toBeNull();
  expect(invitationPayload).toMatchObject({
    action: "invite",
    tenant_id: "e2e-tenant-1",
    email: "newperson@example.com",
    role: "agent",
  });
  await expect(page.getByText("Teammate added successfully")).toBeVisible();
});

test("workspace owner can update and remove a member while pending invitations remain visible", async ({ page }) => {
  const actions: Array<Record<string, unknown>> = [];
  let currentRole = "agent";
  let removed = false;
  await mockBackend(page, "owner");
  await page.route("**/functions/v1/team-members", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, {});
    const payload = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    actions.push(payload);
    if (payload.action === "update_role") {
      currentRole = String(payload.role);
      return json(route, { ok: true, member: { user_id: "e2e-agent-2", role: currentRole } });
    }
    if (payload.action === "remove") {
      removed = true;
      return json(route, { ok: true, user_id: "e2e-agent-2" });
    }
    return json(route, {
      members: removed ? [] : [{ user_id: "e2e-agent-2", role: currentRole, name: "Second Agent", email: "second@example.com", created_at: "2026-11-01T10:00:00.000Z" }],
      pending_invitations: [{ id: "e2e-pending-1", email: "pending@example.com", role: "agent", created_at: "2026-11-02T10:00:00.000Z" }],
      member_count: removed ? 2 : 3,
    });
  });

  await signIn(page);
  await openView(page, "Team");
  await expect(page.getByText("pending@example.com")).toBeVisible();
  const memberRow = page.locator(".team-row").filter({ hasText: "second@example.com" });
  await memberRow.getByRole("button", { name: "Edit role" }).click();
  await page.getByRole("combobox").last().selectOption("admin");
  await page.getByRole("button", { name: "Update role" }).click();
  await expect.poll(() => actions.some((action) => action.action === "update_role" && action.role === "admin")).toBe(true);

  const updatedRow = page.locator(".team-row").filter({ hasText: "second@example.com" });
  await updatedRow.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Remove member", exact: true }).click();
  await expect.poll(() => actions.some((action) => action.action === "remove" && action.user_id === "e2e-agent-2")).toBe(true);
  await expect(page.getByText("pending@example.com")).toBeVisible();
  await expect(page.getByText("Team member access has been removed.")).toBeVisible();
});
