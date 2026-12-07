// Local browser verification of the real SocialAuthRoot and main App entry.
// Provider requests and server responses are synthetic. Backend persistence is
// verified separately by backend/tests/test_member_onboarding.py.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const directory = require("../src/components/academy-directory.json");
const coordinates = require("../src/components/academy-locations.json");

const origin = process.env.DRIVEUP_UI_URL || "http://127.0.0.1:18673";
const base = new URL(origin);
assert.equal(base.hostname, "127.0.0.1");
const provider = "https://unit-test.supabase.co";
const defaults = {
  left_turn: 2,
  uturn: 3,
  congestion: 2,
  max_extra_minutes: 10,
};
const states = {
  first: { status: "required", preferences: { ...defaults } },
  skip: { status: "required", preferences: { ...defaults } },
  existing: { status: "finished", preferences: { ...defaults } },
};
const choices = [
  "크게 어렵진 않아요",
  "많이 어려워요",
  "경험이 없어요",
  "경험이 없어요",
  "별거 아니에요",
  "어려워요",
];
const active = {
  id: "active-before-avatar",
  search_id: "existing-search",
  route_id: "existing-route",
  route_version: 1,
  reroute_generation: 0,
  location_source: "LIVE",
  state: "READY",
  started_at: "2026-11-17T00:00:00Z",
  finished_at: null,
  completion_id: null,
  completion_kind: null,
  route_source: "REAL",
  distance_m: 1100,
  duration_sec: 300,
  distance_kind: "PLANNED_ROUTE",
  location_evidence: "CLIENT_REPORTED",
  reward_status: "NOT_CONNECTED",
  awarded_xp: null,
  resume_requires_location_check: true,
};
const past = {
  ...active,
  id: "past-before-avatar",
  state: "ARRIVAL_ESTIMATED",
  finished_at: "2026-11-17T00:05:00Z",
  completion_id: "navigation-completion/past-before-avatar",
  completion_kind: "ARRIVAL_ESTIMATED",
  reward_status: "AWARDED",
  awarded_xp: 20,
  resume_requires_location_check: false,
};
const pastRerouted = {
  ...past,
  id: "past-with-reroute",
  route_version: 2,
  reroute_generation: 1,
  completion_id: "navigation-completion/past-with-reroute",
  reward_status: "NO_REWARD",
  awarded_xp: 0,
};

async function run() {
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 720 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(7000);
    const pageErrors = [];
    const external = [];
    const writes = [];
    const avatarWrites = [];
    const existingPreferences = { ...states.existing.preferences };
    const accountAvatars = { first: null, existing: null };
    const evidence = process.env.DRIVEUP_AVATAR_EVIDENCE;
    if (evidence) await fs.mkdir(evidence, { recursive: true });
    let account = "first";
    let failRead = true;
    let failWrite = true;
    let failSkip = true;
    let activeEnded = false;
    let finishAttempts = 0;
    let completedTrips = 11;
    let releaseFirstAvatarWrite;
    const firstAvatarWrite = new Promise((release) => {
      releaseFirstAvatarWrite = release;
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const radio = (name) => page.getByRole("radio", { name, exact: true });
    const showHome = () => button("목적지").waitFor();
    const hasSurvey = () => button("설문 시작하기").isVisible();
    const skipHint = page.getByText(
      "나중에 내 정보 → 내 운전 성향에서 설정할 수 있어요.",
      { exact: true },
    );

    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.hostname === "cdn.jsdelivr.net")
        return route.fulfill({ contentType: "text/css", body: "" });
      if (url.origin === provider) {
        if (url.pathname === "/auth/v1/settings")
          return route.fulfill({ json: { external: { google: true } } });
        if (url.pathname === "/auth/v1/authorize")
          return route.fulfill({
            status: 302,
            headers: {
              location: new URL("/auth/callback?code=local-test-code", base)
                .href,
            },
          });
        if (url.pathname === "/auth/v1/token")
          return route.fulfill({
            json: {
              access_token: `test.${account}.token`,
              user: { id: `qa-${account}` },
            },
          });
        if (url.pathname === "/auth/v1/logout")
          return route.fulfill({ status: 204 });
      }
      if (url.origin !== base.origin) {
        external.push(url.href);
        return route.abort();
      }
      if (url.pathname === "/account/health")
        return route.fulfill({ json: { authentication: "SUPABASE_USER" } });
      if (url.pathname === "/auth-check/config")
        return route.fulfill({
          json: { url: provider, publishable_key: "sb_publishable_synthetic" },
        });
      if (url.pathname === "/account/api/v1/preview-status")
        return route.fulfill({
          json: { member_navigation: account === "existing" },
        });
      const owner = /^Bearer test\.(first|skip|existing|legacy)\.token$/.exec(
        request.headers().authorization || "",
      )?.[1];
      if (url.pathname === "/account/api/v1/preferences")
        return route.fulfill({ json: states[owner]?.preferences || defaults });
      if (url.pathname === "/account/api/v1/avatar") {
        if (!owner) return route.fulfill({ status: 401, json: {} });
        if (!(owner in accountAvatars))
          return route.fulfill({ status: 404, json: {} });
        if (request.method() === "GET")
          return route.fulfill({
            json: { avatar_kind: accountAvatars[owner] },
          });
        assert.equal(request.method(), "PUT");
        avatarWrites.push({ owner, ...request.postDataJSON() });
        if (avatarWrites.length === 1) {
          await firstAvatarWrite;
          return route.fulfill({ status: 503, json: {} });
        }
        accountAvatars[owner] = request.postDataJSON().avatar_kind;
        return route.fulfill({ json: { avatar_kind: accountAvatars[owner] } });
      }
      if (
        owner === "existing" &&
        url.pathname.startsWith("/account/api/v1/navigation/sessions")
      ) {
        if (url.pathname.endsWith(`/${active.id}/finish`)) {
          assert.equal(request.method(), "POST");
          assert.equal(request.postDataJSON().outcome, "ABORTED");
          if (++finishAttempts === 1)
            return route.fulfill({ status: 503, json: {} });
          activeEnded = true;
          return route.fulfill({
            json: {
              ...past,
              id: active.id,
              completion_id: `navigation-completion/${active.id}`,
              state: "ABORTED",
              completion_kind: "ABORTED",
              reward_status: "NO_REWARD",
              awarded_xp: 0,
            },
          });
        }
        assert.equal(request.method(), "GET");
        if (url.pathname.endsWith("/active"))
          return route.fulfill({
            json: { attempt: activeEnded ? null : active },
          });
        if (url.pathname.endsWith(`/${active.id}`))
          return route.fulfill({ json: active });
        if (url.pathname.endsWith(`/${past.id}`))
          return route.fulfill({ json: past });
        if (url.pathname.endsWith(`/${pastRerouted.id}`))
          return route.fulfill({ json: pastRerouted });
        return route.fulfill({
          json: { items: [past, pastRerouted, active], next_cursor: null },
        });
      }
      if (url.pathname === "/account/api/v1/onboarding") {
        if (!owner) return route.fulfill({ status: 401, json: {} });
        if (owner === "legacy") return route.fulfill({ status: 404, json: {} });
        const entry = states[owner];
        if (request.method() === "GET") {
          if (owner === "first" && failRead) {
            return route.fulfill({ status: 503, json: {} });
          }
          return route.fulfill({ json: entry });
        }
        assert.equal(request.method(), "PUT");
        const action = request.postDataJSON();
        writes.push({ owner, action });
        if (owner === "first" && failWrite) {
          failWrite = false;
          return route.fulfill({ status: 503, json: {} });
        }
        if (owner === "skip" && failSkip) {
          failSkip = false;
          return route.fulfill({ status: 503, json: {} });
        }
        entry.status = "finished";
        if (action.action === "complete")
          entry.preferences = action.preferences;
        return route.fulfill({ json: entry });
      }
      if (url.pathname === "/account/api/v1/growth")
        return owner === "existing"
          ? route.fulfill({
              json: {
                avatar_kind: accountAvatars.existing,
                xp: 275,
                level: 3,
                avatar_stage: "탐험",
                completed_sessions: completedTrips,
                achievements: [
                  "첫 경로 검색",
                  "첫 이용 완료",
                  "이용 완료 5회",
                  "이용 완료 10회",
                  ...(completedTrips >= 15 ? ["이용 완료 15회"] : []),
                ],
                next_achievements: (completedTrips >= 15
                  ? [20, 25, 30]
                  : [15, 20, 25]
                ).map((target) => ({
                  title: `이용 완료 ${target}회`,
                  completed: completedTrips,
                  target,
                })),
                notice: "기존 성장 기록",
              },
            })
          : route.fulfill({ status: 503, json: {} });
      return route.continue();
    });

    async function login(as) {
      account = as;
      await page.goto(base.href);
      await button("Google로 로그인").click();
    }

    await login("first");
    await button("다시 시도").waitFor();
    failRead = false;
    await button("다시 시도").click();
    const pickerTitle = page.getByRole("heading", {
      name: "함께 달릴 친구를 골라주세요",
    });
    await pickerTitle.waitFor();
    await page.setViewportSize({ width: 320, height: 568 });
    const carousel = page.getByRole("group", { name: "함께 달릴 친구 선택" });
    const stage = carousel.locator(".avatar-carousel-stage");
    const checkCarouselLayout = () =>
      carousel.evaluate((node) => {
        const footer = node.parentElement
          .querySelector("footer")
          .getBoundingClientRect();
        const title = node.parentElement.querySelector("h1");
        const rect = title.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(title);
        const scene = node.querySelector(".avatar-carousel-stage");
        const center = scene
          .querySelector('[data-distance="0"]')
          .getBoundingClientRect();
        const side = scene
          .querySelector('[data-distance="1"]')
          .getBoundingClientRect();
        const dots = node.querySelector(".avatar-carousel-indicators");
        return {
          documentFits: document.documentElement.scrollHeight === innerHeight,
          footerFits: footer.bottom <= innerHeight,
          titleFits: range.getBoundingClientRect().width <= rect.width,
          centered: Math.abs(center.x + center.width / 2 - innerWidth / 2) < 1,
          sideRatio: side.width / center.width,
          centerWidth: center.width,
          dotCount: dots.childElementCount,
          spaced: dots.getBoundingClientRect().bottom < footer.top,
          artwork: [...scene.querySelectorAll("img")].every(
            (image) =>
              image.complete &&
              image.naturalWidth === 1254 &&
              getComputedStyle(image).imageRendering === "pixelated",
          ),
        };
      });
    const checkWidth = async (width, height) => {
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      await stage
        .locator("img")
        .evaluateAll((images) =>
          Promise.all(images.map((img) => img.decode())),
        );
      const layout = await checkCarouselLayout();
      assert.ok(
        layout.documentFits &&
          layout.footerFits &&
          layout.titleFits &&
          layout.centered &&
          layout.spaced &&
          layout.artwork,
        JSON.stringify(layout),
      );
      assert.ok(layout.sideRatio >= 0.7 && layout.sideRatio <= 0.8);
      assert.equal(layout.dotCount, 3);
      assert.ok(
        width === 320 ? layout.centerWidth >= 155 : layout.centerWidth >= 185,
      );
    };
    const getTypography = (region) =>
      page.locator(region).evaluate((element) => {
        const selectors = {
          brand: ".brand",
          heading: "h1",
          primary: ".actions .primary",
          secondary: ".actions .secondary",
        };
        return Object.fromEntries(
          Object.entries(selectors).map(([key, selector]) => {
            const style = getComputedStyle(element.querySelector(selector));
            return [
              key,
              [
                style.fontFamily,
                style.fontSize,
                style.lineHeight,
                style.fontWeight,
              ],
            ];
          }),
        );
      });
    const choose = async (kind, name) => {
      await carousel.getByRole("button", { name, exact: true }).click();
      assert.equal(await carousel.getAttribute("data-avatar-kind"), kind);
      assert.equal(
        await carousel
          .getByRole("button", { name, exact: true })
          .getAttribute("aria-current"),
        "true",
      );
    };
    const drag = async (distance, from = 0.5) => {
      const bounds = await stage.boundingBox();
      assert.ok(bounds);
      const x = bounds.x + bounds.width * from;
      const y = bounds.y + bounds.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + distance, y, { steps: 12 });
      await page.mouse.up();
    };
    await checkWidth(320, 568);
    const compactType = await getTypography(".member-avatar-picker");
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "chick");
    assert.equal(await hasSurvey(), false);
    assert.deepEqual(avatarWrites, []);
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "carousel-320x568.png"),
        animations: "disabled",
      });
    await checkWidth(390, 844);
    const tallType = await getTypography(".member-avatar-picker");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // Start within the same half for both directions, including the wrap boundary.
    await drag(132, 0.62);
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "penguin");
    await drag(-150, 0.62);
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "chick");
    await drag(-145, 0.38);
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "parrot");
    await drag(12);
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "parrot");
    await carousel
      .getByText("새로운 길을 즐기는 앵무새예요.", { exact: true })
      .waitFor();
    await carousel
      .getByRole("button", { name: "앵무새", exact: true })
      .press("ArrowRight");
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "penguin");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("driveup-native-resume")),
    );
    await choose("chick", "병아리");
    await page.waitForFunction(
      () =>
        !document
          .querySelector(".avatar-carousel")
          .getAnimations({ subtree: true })
          .some((animation) => animation.playState === "running"),
    );
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "carousel-390x844.png"),
        animations: "disabled",
      });
    await button("이 친구와 시작하기").click();
    await page
      .getByRole("dialog", { name: "병아리와 함께 달릴까요?" })
      .waitFor();
    await button("다시 고르기").click();
    assert.deepEqual(avatarWrites, []);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await choose("penguin", "펭귄");
    await button("이 친구와 시작하기").click();
    await page.getByRole("dialog", { name: "펭귄과 함께 달릴까요?" }).waitFor();
    await page
      .getByText("한 번 선택하면 바꿀 수 없어요.", { exact: true })
      .waitFor();
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "confirm-penguin.png"),
        animations: "disabled",
      });
    await button("선택 확정").evaluate((element) => {
      element.click();
      element.click();
    });
    await button("저장 중").waitFor();
    assert.equal(await button("저장 중").isEnabled(), false);
    assert.equal(await button("다시 고르기").isEnabled(), false);
    releaseFirstAvatarWrite();
    await page
      .getByRole("alert")
      .filter({ hasText: /아바타를 저장하지/ })
      .waitFor();
    assert.deepEqual(avatarWrites, [
      { owner: "first", avatar_kind: "penguin" },
    ]);
    assert.equal(await carousel.getAttribute("data-avatar-kind"), "penguin");
    await button("다시 시도").click();
    await button("설문 시작하기").waitFor();
    const compareTypography = (picker, survey) => {
      for (const name of ["brand", "primary", "secondary"])
        assert.deepEqual(picker[name], survey[name]);
      assert.equal(picker.heading[0], survey.heading[0]);
      assert.equal(picker.heading[3], survey.heading[3]);
      assert.ok(parseFloat(picker.heading[1]) < parseFloat(survey.heading[1]));
      return {
        brand: picker.brand[1],
        title: picker.heading[1],
        surveyTitle: survey.heading[1],
        button: picker.primary[1],
      };
    };
    const compactSurveyType = await getTypography(".du-onboarding .view");
    await page.setViewportSize({ width: 390, height: 844 });
    const tallSurveyType = await getTypography(".du-onboarding .view");
    console.log(
      "Typography verified",
      JSON.stringify({
        compact: compareTypography(compactType, compactSurveyType),
        tall: compareTypography(tallType, tallSurveyType),
      }),
    );
    if (evidence) {
      await page.screenshot({
        path: path.join(evidence, "survey-intro-reference-390x844.png"),
        animations: "disabled",
      });
    }
    await page.setViewportSize({ width: 320, height: 720 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await button("설문 시작하기").click();
    assert.equal(await button("다음").isEnabled(), false);
    const question = page.locator(".du-onboarding .question");
    const firstAnimation = await question.evaluate((root) => ({
      typing: getComputedStyle(root.querySelector(".question-letter"))
        .animationName,
      choice: getComputedStyle(root.querySelector(".choice")).animationName,
    }));
    assert.match(firstAnimation.typing, /question-letter-in$/);
    assert.match(firstAnimation.choice, /question-choice-in$/);
    const firstChoice = radio(choices[0]);
    await firstChoice.check();
    await firstChoice.press("Tab");
    assert.equal(
      await firstChoice.evaluate(
        (node) => getComputedStyle(node.parentElement).animationName,
      ),
      "none",
    );
    await button("다음").click();
    await button("이전 화면으로").click();
    assert.equal(await firstChoice.isChecked(), true);
    assert.equal(await question.locator(".question-letter").count(), 0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const choiceStarts = [];
    const checkLayout = () =>
      question.evaluate((root) => {
        const choicesBox = root
          .querySelector(".choices")
          .getBoundingClientRect();
        const questionBox = root.getBoundingClientRect();
        const context = root.querySelector("#onboarding-context");
        const fixedLine = context.querySelector(".question-single-line");
        return {
          top: Math.round(choicesBox.top - questionBox.top),
          overflow: fixedLine
            ? fixedLine.scrollWidth > fixedLine.clientWidth
            : false,
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
    for (const [index, choice] of choices.entries()) {
      const scenario = page.locator("#onboarding-context");
      if (index === 4) assert.match(await scenario.innerText(), /표지판.*방향/);
      if (index === 5) assert.match(await scenario.innerText(), /합류.*차선/);
      choiceStarts.push(await checkLayout());
      await radio(choice).check();
      await button("다음").click();
    }
    choiceStarts.push(await checkLayout());
    assert.equal(new Set(choiceStarts.map((state) => state.top)).size, 1);
    assert.equal(
      choiceStarts.some((state) => state.overflow || state.pageOverflow),
      false,
    );
    await radio("15분").check();
    await button("추천 성향 보기").click();
    const left = page.getByRole("button", { name: /좌회전 부담/ });
    await left.click();
    const wheel = page.getByRole("listbox");
    await wheel.press("End");
    await button("선택").click();
    assert.match(await left.innerText(), /4/);

    const minutes = page.getByRole("spinbutton", { name: /100km/ });
    await minutes.fill("18");
    await button("마지막 문항으로").click();
    await radio("20분").check();
    await button("추천 성향 보기").click();
    assert.equal(await minutes.inputValue(), "18");
    assert.match(await left.innerText(), /4/);
    await minutes.fill("31");
    await button("완료").click();
    await page.getByRole("alert").filter({ hasText: /0~30/ }).waitFor();
    assert.equal(writes.length, 0);
    await minutes.fill("18");
    await button("완료").click();
    await page.getByRole("alert").filter({ hasText: /저장/ }).waitFor();
    assert.equal(await minutes.inputValue(), "18");
    assert.match(await left.innerText(), /4/);
    assert.equal(
      await page.getByRole("heading", { name: "환영해요!" }).count(),
      0,
    );

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await button("완료").click();
    const welcome = page.getByRole("heading", { name: "환영해요!" });
    await welcome.waitFor();
    assert.match(
      await welcome.evaluate((node) => getComputedStyle(node).animationName),
      /welcome-pop$/,
    );
    assert.equal(
      await page.locator(".du-onboarding .confetti span").count(),
      34,
    );
    await showHome();
    assert.equal(writes.length, 2);
    assert.equal(await skipHint.count(), 0);
    assert.equal(writes[1].owner, "first");
    assert.equal(writes[1].action.action, "complete");
    assert.deepEqual(writes[1].action, writes[0].action);
    assert.equal(states.first.preferences.left_turn, 4);
    assert.equal(states.first.preferences.uturn, 4);
    assert.equal(states.first.preferences.congestion, 2);
    assert.equal(states.first.preferences.complex_maneuver, 2);
    assert.equal(states.first.preferences.max_extra_minutes_per_100km, 18);
    assert.equal(states.first.preferences.max_extra_minutes, 10);
    await button("내 정보").click();
    await button("내 운전 성향").click();
    assert.equal(
      await page
        .getByRole("spinbutton", { name: "100km당 추가 허용 시간(분)" })
        .inputValue(),
      "18",
    );

    for (const member of ["first", "existing", "legacy"]) {
      await login(member);
      if (member === "existing") {
        const recovery = page.getByText("종료하지 않은 안내가 있어요", {
          exact: true,
        });
        await recovery.waitFor();
        assert.equal(await pickerTitle.count(), 0);
        assert.equal(avatarWrites.length, 2);
        if (evidence)
          await page.screenshot({
            path: path.join(evidence, "existing-recovery-before-choice.png"),
            animations: "disabled",
          });
        await button("나중에").click();
        await button("미종료 안내 다시 확인").waitFor();
        await button("함께 달릴 친구 고르기").click();
        await pickerTitle.waitFor();
        await button("이전 화면으로").click();
        await button("내 정보").click();
        await button("함께 달릴 친구 고르기").click();
        await button("앵무새").click();
        await button("이 친구와 시작하기").click();
        await button("선택 확정").click();
        await page
          .locator(
            '.avatar-profile-link img[data-avatar-kind="parrot"][data-avatar-level="3"]',
          )
          .waitFor();
        assert.equal(await button("함께 달릴 친구 고르기").count(), 0);
        const menu = await page
          .locator(".account-menu button")
          .allTextContents();
        const savedPlace = menu.findIndex((label) =>
          label.includes("즐겨찾는 장소"),
        );
        assert.ok(
          savedPlace >= 0 && menu[savedPlace + 1].includes("업적 도감"),
        );
        await button("업적 도감").click();
        await page
          .getByRole("heading", { name: "업적 도감", exact: true })
          .waitFor();
        const xpTab = page.getByRole("tab", { name: "XP 받는 방법" });
        await xpTab.click();
        const xpRules = page.getByRole("tabpanel", { name: "XP 받는 방법" });
        await xpRules.getByText("+5 XP", { exact: true }).waitFor();
        await xpRules.getByText("+20 XP", { exact: true }).waitFor();
        await xpRules.getByText("구간당 +2 XP", { exact: true }).waitFor();
        await xpRules.getByText("구간당 +4 XP", { exact: true }).waitFor();
        await xpRules.getByText(/어린이 보호구역에서 적용 속도/).waitFor();
        await xpRules.getByText("추가 XP가 없는 경우").click();
        await xpRules.getByText(/재탐색으로 경로가 바뀐 뒤 도착/).waitFor();
        await xpRules.getByText(/도착 전에 직접 종료/).waitFor();
        await xpRules.getByText(/배지 자체의 추가 보상은 0 XP/).waitFor();
        await xpTab.focus();
        await page.keyboard.press("ArrowLeft");
        assert.equal(await xpRules.isVisible(), false);
        assert.equal(
          await page
            .getByRole("tab", { name: "내 업적" })
            .getAttribute("aria-selected"),
          "true",
        );
        await button("이전 화면으로").click();
        await page
          .getByRole("heading", { name: "내 정보", exact: true })
          .waitFor();
        await button("내 아바타 상세 보기").click();
        await page.getByText("275 XP", { exact: true }).waitFor();
        await page
          .locator(
            '.avatar-portrait img[data-avatar-kind="parrot"][data-avatar-level="3"]',
          )
          .waitFor();
        if (evidence)
          await page.screenshot({
            path: path.join(evidence, "existing-level-3-320.png"),
            fullPage: true,
            animations: "disabled",
          });
        await button("경험 단계 미리보기").click();
        await page
          .locator(
            '.avatar-portrait img[data-avatar-kind="parrot"][data-avatar-level="4"]',
          )
          .waitFor();
        await button("이전 화면으로").click();
        await button("기록").click();
        await page.getByText("275 XP", { exact: true }).waitFor();
        await page
          .locator(
            '.driver-summary img[data-avatar-kind="parrot"][data-avatar-level="3"]',
          )
          .waitFor();
        await page
          .getByRole("progressbar", { name: "이용 완료 15회" })
          .waitFor();
        const achievements = page.getByRole("tabpanel", { name: "업적" });
        assert.equal(await achievements.getByRole("progressbar").count(), 3);
        assert.equal(
          await achievements.getByText("저장된 이용 완료").count(),
          0,
        );
        const cards = await achievements
          .locator(
            ".achievement-stack > .driver-summary, .achievement-stack > .achievement-panel",
          )
          .evaluateAll((nodes) =>
            nodes.map((node) => ({
              top: node.getBoundingClientRect().top,
              bottom: node.getBoundingClientRect().bottom,
            })),
          );
        assert.equal(cards.length, 2);
        assert.ok(Math.abs(cards[1].top - cards[0].bottom - 12) < 1.5);
        assert.equal(
          await page.getByText("이용 완료 10회", { exact: true }).count(),
          1,
        );
        await button("업적 도감 →").click();
        await page
          .getByRole("heading", { name: "업적 도감", exact: true })
          .waitFor();
        await page.getByRole("progressbar", { name: "이용 완료 15회" }).waitFor();
        assert.equal(await page.getByRole("progressbar").count(), 3);
        const unearned = page.getByRole("region", { name: "미달성 업적" });
        await unearned.getByText("경로 탐색", { exact: true }).waitFor();
        await unearned.getByText("아바타 성장", { exact: true }).waitFor();
        await unearned.getByText("이용 완료", { exact: true }).click();
        await unearned
          .getByRole("button", { name: "이용 완료 업적 더 보기" })
          .click();
        await unearned.getByText("이용 완료 110회", { exact: true }).waitFor();
        assert.equal(
          await page.locator(".achievement-section-divider").count(),
          1,
        );
        await button("이전 화면으로").click();
        await page.getByRole("tab", { name: "주행 기록" }).click();
        await page.getByText("저장된 이용 완료", { exact: true }).waitFor();
        await page.getByText("11회", { exact: true }).waitFor();
        await page.getByRole("button", { name: /주행 완료.*\+20 XP/ }).click();
        await page
          .locator(".trip-award-total").getByText("+20 XP", { exact: true })
          .waitFor();
        await page
          .locator(
            '.member-trip-avatar img[data-avatar-kind="parrot"][data-avatar-level="3"]',
          )
          .waitFor();
        await button("주행 기록으로 돌아가기").click();
        await page.getByRole("button", { name: /주행 완료.*\+0 XP/ }).click();
        await page.getByText("재탐색으로 경로 변경", { exact: true }).waitFor();
        await button("내 정보").click();
        completedTrips = 15;
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.evaluate(() =>
          window.dispatchEvent(new Event("driveup-growth-saved")),
        );
        const toast = page
          .locator(".achievement-notice")
          .filter({ hasText: "이용 완료 15회 업적 완료!" });
        await page.waitForTimeout(2300);
        assert.equal(await toast.count(), 0);
        const activeCheck = page.waitForResponse((response) =>
          response.url().endsWith("/navigation/sessions/active"),
        );
        await button("기록").click();
        assert.equal((await (await activeCheck).json()).attempt.id, active.id);
        assert.equal(await toast.count(), 0);
        await button("내 정보").click();
        activeEnded = true;
        await button("기록").click();
        await toast.waitFor();
        const toastStyle = await toast.evaluate((item) => {
          const style = getComputedStyle(item);
          return {
            duration: style.animationDuration,
            weight: style.fontWeight,
            background: style.backgroundColor,
          };
        });
        assert.deepEqual(toastStyle, {
          duration: "0.7s",
          weight: "400",
          background: "rgb(234, 247, 255)",
        });
        await page.evaluate(() =>
          window.dispatchEvent(new Event("driveup-growth-saved")),
        );
        await toast.waitFor({ state: "hidden" });
        await page.emulateMedia({ reducedMotion: "reduce" });
        assert.equal(await page.locator(".achievement-notice").count(), 0);
        activeEnded = false;
        await login(member);
        await recovery.waitFor();
        await button("안내 종료").click();
        await page
          .getByRole("alert")
          .getByText("안내 종료를 확인하지 못했어요. 다시 시도해 주세요.")
          .waitFor();
        await button("안내 종료").click();
        await recovery.waitFor({ state: "hidden" });
        assert.equal(finishAttempts, 2);
        await page.getByAltText("지도를 펼쳐 든 병아리").waitFor();
        assert.deepEqual(states.existing.preferences, existingPreferences);
        assert.equal(accountAvatars.existing, "parrot");
      }
      await showHome();
      assert.equal(await hasSurvey(), false);
      assert.equal(await pickerTitle.count(), 0);
      assert.equal(await button("함께 달릴 친구 고르기").count(), 0);
    }

    await login("skip");
    await button("나중에 설정할게요").click();
    await page.getByRole("alert").filter({ hasText: /저장/ }).waitFor();
    assert.equal(await skipHint.count(), 0);
    await button("나중에 설정할게요").click();
    await showHome();
    await skipHint.waitFor();
    assert.deepEqual(writes[3], { owner: "skip", action: { action: "skip" } });
    assert.deepEqual(states.skip.preferences, defaults);
    assert.equal(await button("성향 설정").innerText(), "성향 설정");
    await button("성향 설정 안내 닫기").click();
    assert.equal(await skipHint.count(), 0);
    await button("성향 설정").click();
    await page.getByRole("heading", { name: "내 운전 성향" }).waitFor();
    await button("이전 화면으로").click();
    await showHome();
    assert.equal(await skipHint.count(), 0);
    await login("skip");
    await showHome();
    assert.equal(await hasSurvey(), false);
    assert.equal(await skipHint.count(), 0);
    assert.equal(writes.length, 4);
    assert.deepEqual(avatarWrites, [
      { owner: "first", avatar_kind: "penguin" },
      { owner: "first", avatar_kind: "penguin" },
      { owner: "existing", avatar_kind: "parrot" },
    ]);

    await page.goto(base.href);
    await button("Google로 로그인").waitFor();
    await button("카카오로 로그인").waitFor();
    const publicAcademies = button("로그인 없이 운전학원 비교");
    const academyPanel = page.getByRole("tabpanel", {
      name: "운전학원 비교",
      exact: true,
    });
    const nationalList = academyPanel.getByRole("heading", {
      name: `학원 ${directory.schools.length}곳`,
      exact: true,
    });
    await page.route("https://tiles.openfreemap.org/styles/liberty", (route) =>
      route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
    );
    const guestRequests = [];
    const observeGuest = (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/account/") || pathname.startsWith("/api/"))
        guestRequests.push([request.method(), pathname, request.headers().authorization]);
    };
    page.on("request", observeGuest);
    await publicAcademies.click();
    await nationalList.waitFor();
    assert.equal(
      await academyPanel.locator(".academy-cards li").count(),
      directory.schools.length,
    );
    const addressOnly = directory.schools.find(
      ([serial, region]) => !coordinates.locations[region + "-" + serial],
    );
    if (addressOnly) {
      const [serial, region] = addressOnly;
      await page.route(base.origin + "/api/v1/places?*", (route) =>
        route.fulfill({ json: { items: [] } }),
      );
      await academyPanel
        .locator(`button[aria-controls="academy-info-${region}-${serial}"]`)
        .click();
      await academyPanel.getByText("지도 위치 미확인", { exact: true }).waitFor();
    } else {
      await academyPanel
        .locator('button[aria-controls="academy-info-47280-301"]')
        .click();
      await academyPanel.locator("[data-academy-selection]", { hasText: "문경" })
        .waitFor({ state: "attached" });
    }
    assert.equal(await page.evaluate(() => history.state?.driveupScreenBack), true);
    await button("← 돌아가기").click();
    await publicAcademies.waitFor();
    assert.notEqual(await page.evaluate(() => history.state?.driveupScreenBack), true);
    await page.waitForFunction(() => history.state?.driveupScreenBack === undefined);
    await publicAcademies.click();
    await nationalList.waitFor();
    assert.equal(await page.evaluate(() => history.state?.driveupScreenBack), true);
    await page.goBack();
    await publicAcademies.waitFor();
    assert.equal(await academyPanel.count(), 0);
    page.off("request", observeGuest);
    assert.deepEqual(
      guestRequests,
      addressOnly ? [["GET", "/api/v1/places", undefined]] : [],
    );
    assert.equal(await page.evaluate(() => history.state?.driveupScreenBack), undefined);
    assert.equal(await button("예시로 둘러보기").count(), 0);
    assert.equal(await hasSurvey(), false);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.equal(writes.length, 4);
    assert.deepEqual(external, []);
    assert.deepEqual(pageErrors, []);
    console.log(
      "PASS member onboarding: first-login avatar selection and retry, later selection without lost growth/history/guidance, fixed 7-question survey, welcome → Home, repeat login and legacy support",
    );
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
