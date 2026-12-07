const assert = require("node:assert/strict");

const preferenceOptions = ["없음", "낮음", "보통", "높음", "매우 높음"];

async function selectPreference(page, label, option) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

// Exercise the same place search and separate preferences screen as a user.
async function normalCompare(page, id, extra = 10, prefs = {}) {
  const response = await page.request.get(
    new URL("/api/v1/replay/samples", page.url()).href,
  );
  const sample = (await response.json()).items.find((s) => s.id === id);
  assert(sample, "saved input exists for QA");
  if (!(await page.locator(".screen-home").count()))
    await page
      .getByRole("button", { name: "이전 화면으로", exact: true })
      .first()
      .click();
  await page.getByRole("button", { name: "내 정보", exact: true }).click();
  await page.getByRole("button", { name: "내 운전 성향", exact: true }).click();
  assert.equal(await page.getByLabel("시연 표본", { exact: true }).count(), 0);
  const values = {
    "좌회전 부담": 2,
    "유턴 부담": 3,
    "혼잡 부담": 2,
    "우회전 부담": "",
    "복잡 안내 부담": "",
    ...prefs,
  };
  let unexpected = 0;
  const watch = (request) => {
    if (request.url().endsWith("/api/v1/routes/analyze")) unexpected++;
  };
  page.on("request", watch);
  for (const [label, value] of Object.entries(values)) {
    const option = value === "" ? "따로 정하지 않음" : preferenceOptions[value];
    await selectPreference(page, label, option);
  }
  await page
    .getByLabel("추가 허용시간(분)", { exact: true })
    .fill(String(extra));
  await page.getByRole("button", { name: "내 성향 저장", exact: true }).click();
  await page.locator(".screen-home").waitFor();
  page.off("request", watch);
  assert.equal(unexpected, 0, "preferences must not search routes");
  for (const [field, place] of [
    ["출발지", sample.origin],
    ["목적지", sample.destination],
  ]) {
    await page.getByRole("button", { name: field, exact: true }).click();
    await page.getByRole("textbox").fill(place.name);
    await page.getByRole("button", { name: "검색", exact: true }).click();
    const buttons = page.locator("button[data-place-name]");
    let choices = buttons.filter({
      has: page.getByText(place.name, { exact: true }),
    });
    // Old replay origins share exact coordinates but different provenance
    // labels. Only use the address to disambiguate genuinely distinct entries.
    if ((await choices.count()) > 1) {
      choices = choices.filter({
        has: page.getByText(place.address, { exact: true }),
      });
      assert.equal(
        await choices.count(),
        1,
        "saved-place QA input is ambiguous",
      );
    }
    await choices.first().click();
  }
  const pending = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/routes/analyze") &&
      r.request().method() === "POST",
  );
  await page.getByRole("button", { name: /나에게 맞는 길 찾기/ }).click();
  const res = await pending,
    body = await res.json();
  if (res.ok()) await page.getByRole("radio").last().waitFor();
  else
    await page.getByText("경로를 비교하지 못했어요", { exact: true }).waitFor();
  assert(
    !/\b(?:(?:SHORT|AS)-\d{3}|(?:ML|LG|XL|S|L|M)\d{2})\b/.test(
      await page.locator("body").innerText(),
    ),
    "test IDs must not be visible",
  );
  return { res, body };
}
module.exports = { normalCompare, selectPreference };
