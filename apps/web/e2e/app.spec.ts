import { expect, test } from "@playwright/test";

// Runs against a running stack (docker compose up) whose web app has WEB_API_KEY set. Each run uploads its own scan.
test.describe.configure({ mode: "serial" });

// A 30 × 30 m coloured grid as text: small enough to convert in a second.
const xyz = Array.from({ length: 3600 }, (_, i) => `${(i % 60) / 2} ${Math.floor(i / 60) / 2} ${(i % 7) / 10} 200 ${i % 256} 90`).join(
  "\n",
);
let link = "";

test("pages send security headers and keep links out of search engines", async ({ request }) => {
  const res = await request.get("/");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(await res.text()).toContain('<meta name="robots" content="noindex, nofollow"');
});

test("a surveyor uploads a scan, sees it in 3D and makes a link", async ({ page }) => {
  await page.goto("/");
  await page
    .getByLabel("Point cloud (.las or .xyz)")
    .setInputFiles({ name: "e2e-yard.xyz", mimeType: "text/plain", buffer: Buffer.from(xyz) });
  await page.getByLabel("Name").fill("E2E yard");
  await page.getByRole("button", { name: "Upload" }).click();
  await expect(page.getByRole("heading", { name: "E2E yard" })).toBeVisible();
  await expect(page.getByText("Ready", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("img", { name: /3D view of E2E yard/ })).toBeVisible();
  await expect(page.getByText("All 3,600 points shown")).toBeVisible();
  await expect(page.getByText("30 × 30 × 1 m")).toBeVisible();

  await page.getByLabel("Who is it for").fill("Client: site manager");
  await page.getByRole("button", { name: "Make a link" }).click();
  const shown = page.locator("code", { hasText: "/s/" });
  await expect(shown).toBeVisible();
  link = (await shown.textContent())!;
  await expect(page.getByRole("cell", { name: "Client: site manager" })).toBeVisible();
});

test("anyone with the link sees the scan, until it is turned off", async ({ page }) => {
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "E2E yard" })).toBeVisible();
  await expect(page.getByText("All 3,600 points shown")).toBeVisible();
  await expect(page.getByRole("link")).toHaveCount(0);

  await page.goto("/");
  await page.getByRole("link", { name: "E2E yard" }).first().click();
  await expect(page.getByRole("cell", { name: "1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Turn off" }).first().click();
  await expect(page.getByText("Turned off", { exact: true }).first()).toBeVisible();
  const gone = await page.goto(link);
  expect(gone?.status()).toBe(404);
  await expect(page.getByText(/may have expired or been turned off/)).toBeVisible();
});

test("a file in another format is refused with the reason", async ({ page }) => {
  await page.goto("/");
  await page
    .getByLabel("Point cloud (.las or .xyz)")
    .setInputFiles({ name: "site.laz", mimeType: "application/octet-stream", buffer: Buffer.alloc(100) });
  await page.getByRole("button", { name: "Upload" }).click();
  await expect(page.getByRole("status").filter({ hasText: /LAZ \(compressed LAS\) is not supported yet/ })).toBeVisible();
});
