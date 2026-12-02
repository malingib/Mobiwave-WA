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

test("validates personal signup details before moving to company setup", async ({ page }) => {
  let authRequests = 0;
  await page.route("**/auth/v1/**", async (route) => {
    authRequests += 1;
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "unexpected auth request" }) });
  });

  await page.goto("/login?mode=signup");
  await page.locator("#auth-email").fill("new.user@example.com");
  await page.locator("#signup-full-name").fill("New User");
  await page.locator("#signup-phone").fill("12345");
  await page.getByRole("button", { name: /continue/i }).click();

  await expect(page.locator(".auth-feedback")).toContainText("international format");
  expect(authRequests).toBe(0);
});

test("advances to company details only after valid personal signup inputs", async ({ page }) => {
  await page.goto("/login?mode=signup");
  await page.locator("#auth-email").fill("new.user@example.com");
  await page.locator("#signup-full-name").fill("New User");
  await page.locator("#signup-phone").fill("+254712345678");
  await page.getByRole("button", { name: /continue/i }).click();

  await expect(page.locator("#signup-company")).toBeVisible();
  await expect(page.locator("#signup-business-type")).toBeVisible();
});
