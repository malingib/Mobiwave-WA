import { expect, test } from "@playwright/test";

test("rejects malformed email before calling Supabase Auth", async ({ page }) => {
  let authRequests = 0;
  await page.route("**/auth/v1/**", async (route) => {
    authRequests += 1;
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "unexpected auth request" }) });
  });

  await page.goto("/login");
  await page.locator("#auth-email").fill("not..valid@example.com");
  await page.locator("#auth-password").fill("CorrectHorse123!");
  await page.getByRole("button", { name: /sign in securely/i }).click();

  await expect(page.locator(".auth-feedback")).toContainText("valid work email");
  expect(authRequests).toBe(0);
});

test("rejects weak signup passwords before calling Supabase Auth", async ({ page }) => {
  let authRequests = 0;
  await page.route("**/auth/v1/**", async (route) => {
    authRequests += 1;
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "unexpected auth request" }) });
  });

  await page.goto("/login?mode=signup");
  await page.locator("#auth-email").fill("new.user@example.com");
  await page.locator("#auth-password").fill("lowercaseonly123");
  await page.getByRole("button", { name: /create account/i }).click();

  await expect(page.locator(".auth-feedback")).toContainText("uppercase letters");
  expect(authRequests).toBe(0);
});
