import { expect, test, type Page } from "@playwright/test";

async function signInFixture(page: Page) {
  const user = { id: "11111111-1111-4111-8111-111111111111", aud: "authenticated", role: "authenticated", email: "learner@example.test", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"), Buffer.from(JSON.stringify({ sub: user.id, aud: "authenticated", role: "authenticated", exp })).toString("base64url"), "fixture-signature"].join(".");
  const session = { access_token: jwt, refresh_token: "fixture-refresh-token", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
  await page.context().addCookies([{ name: "sb-127-auth-token", value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`, domain: "localhost", path: "/", sameSite: "Lax" }]);
  await page.route("**/api/learn/progress", (route) => route.fulfill({ json: { modules: [] } }));
  await page.route("**/api/learn/progress/lesson", (route) => route.fulfill({ json: { ok: true } }));
}

async function mockQuiz(page: Page, failures = { load: 0, save: 0 }) {
  let sequence = 0;
  await page.route("**/api/learn/module-question", (route) => {
    if (failures.load-- > 0) return route.fulfill({ status: 503, json: { message: "Question service temporarily unavailable" } });
    const moduleId = route.request().postDataJSON().module_id;
    sequence++;
    return route.fulfill({ json: { id: `22222222-2222-4222-8222-${String(sequence).padStart(12, "0")}`, module_id: moduleId, question_level: "beginner", question: `Court question ${sequence}: which dimensions are correct?`, options: ["18 m × 9 m", "20 m × 10 m", "16 m × 8 m", "14 m × 7 m"] } });
  });
  await page.route("**/api/learn/module-attempt", (route) => {
    if (failures.save-- > 0) return route.fulfill({ status: 503, json: { error: "Answer service temporarily unavailable" } });
    return route.fulfill({ json: { correct: false, answer: "20 m × 10 m", explanation: "Fixture feedback for the completion flow.", rule_reference: "Rule 1.1", source_excerpt: "Fixture source passage for browser testing.", source_title: "Test source" } });
  });
}

test("requires ten answers, restores progress, and permits continuation without a passing score", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signInFixture(page);
  await mockQuiz(page);
  await page.goto("/learn/facilities");
  await page.getByRole("button", { name: /Balls$/ }).click();
  const next = page.getByRole("navigation", { name: "Next module", exact: true });
  await expect(next.getByRole("link")).toBeVisible();
  await page.getByRole("button", { name: "Start Quiz", exact: true }).click();
  for (let number = 1; number <= 10; number++) {
    await expect(page.getByText(`Question ${number} of 10`, { exact: true })).toBeVisible();
    await expect(next.getByRole("button")).toBeDisabled();
    await page.getByRole("button", { name: /18 m × 9 m/ }).click();
    await expect(page.getByText(`${number}/10 answered`, { exact: true })).toBeVisible();
    if (number === 5) {
      await page.reload();
      await page.getByRole("button", { name: /Balls$/ }).click();
      await expect(page.getByText("5/10 answered", { exact: true })).toBeVisible();
    }
    if (number < 10) await page.getByRole("button", { name: "Next question", exact: true }).click();
  }
  await expect(page.getByText("Quiz complete", { exact: true })).toBeVisible();
  await expect(page.getByText(/Your score: 0\/10/)).toBeVisible();
  await expect(next.getByRole("link")).toBeVisible();
  await page.getByRole("region", { name: "Module quiz", exact: true }).screenshot({ path: testInfo.outputPath("completed-quiz.png") });
  expect(errors).toEqual([]);
});

test("recovers generation and submission failures without losing an answer or counting failures", async ({ page }) => {
  await signInFixture(page);
  await mockQuiz(page, { load: 1, save: 1 });
  await page.goto("/learn/facilities");
  await page.getByRole("button", { name: /Balls$/ }).click();
  await page.getByRole("button", { name: "Start Quiz", exact: true }).click();
  await expect(page.getByRole("region", { name: "Module quiz", exact: true }).getByRole("alert")).toContainText("Question service temporarily unavailable");
  await page.getByRole("button", { name: "Retry loading question" }).click();
  await page.getByRole("button", { name: /18 m × 9 m/ }).click();
  await expect(page.getByRole("region", { name: "Module quiz", exact: true }).getByRole("alert")).toContainText("Answer service temporarily unavailable");
  await expect(page.getByRole("button", { name: /18 m × 9 m/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("0/10 answered", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry saving answer" }).click();
  await expect(page.getByText("1/10 answered", { exact: true })).toBeVisible();
});

test("navigates from a long module to a shorter module without stale lesson state", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signInFixture(page);
  await page.goto("/learn/actions");
  await page.getByRole("button", { name: /Block$/ }).click();
  await page.getByRole("link", { name: "Next: Interruptions & Delays" }).click();
  await expect(page.getByRole("heading", { name: "Regular Interruptions", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("shows a not-found page for an unknown module", async ({ page }) => {
  await signInFixture(page);
  await page.goto("/learn/unknown-module");
  await expect(page.getByRole("heading", { name: "404", exact: true })).toBeVisible();
});
