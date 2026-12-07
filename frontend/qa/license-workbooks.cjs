const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const questions = require("../src/components/license-questions-20261130.json");

const library = [
  ["mixed", "공식 문자형 전체", () => true],
  [
    "junction",
    "교차로와 신호",
    (q) => /교차로|신호등|신호기|교통신호|비보호\s*좌회전/.test(q.question),
  ],
  [
    "pedestrian",
    "보행자 보호",
    (q) => /보행자|횡단보도|(?:어린이|노인|장애인)\s*보호구역/.test(q.question),
  ],
  [
    "weather",
    "악천후·야간 운전",
    (q) =>
      /빙판|결빙|눈길|빗길|안개|폭우|강우|폭설|적설|악천후|도로\s*살얼음|야간|밤길|눈이 내|비가 내|미끄러운 노면/.test(
        q.question,
      ),
  ],
  ["multiple", "두 개 고르기", (q) => q.answer.length === 2],
];

async function run() {
  const { createServer } = await import("vite");
  const server = await createServer({
    root: path.resolve(__dirname, ".."),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 53154, strictPort: false },
  });
  await server.listen();
  const { passengerCarQuestions } = await server.ssrLoadModule(
    "/src/components/license-passenger-car.ts",
  );
  assert.equal(passengerCarQuestions.size, 50);
  const books = [
    ["passenger", "승용차 기본 연습", (q) => passengerCarQuestions.has(q.id)],
    ...library,
  ];
  const browser = await chromium.launch({
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : "chromium"),
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      reducedMotion: "reduce",
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.abort(),
    );
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const tab = (name) => page.getByRole("tab", { name, exact: true });
    await button("로그인 없이 시작하기").click();
    await button("운전면허").click();
    await tab("학과시험 문제집").click();
    await page.getByRole("heading", { name: "문제집 선택" }).waitFor();
    assert.equal(
      await page
        .getByText("운전면허 필기시험 공식 문항을 무작위 순서로 풀어요.")
        .count(),
      0,
    );
    const mascot = page.locator(".license-quiz-study-chick");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      await mascot.evaluate((image) => image.decode());
      const art = await mascot.boundingBox();
      const copy = await page
        .getByRole("heading", { name: "문제집 선택" })
        .boundingBox();
      const options = await page.locator(".license-quiz-length").boundingBox();
      assert.ok(art.x >= copy.x + copy.width);
      assert.ok(art.y + art.height <= options.y);
      assert.ok(art.x + art.width <= width);
    }
    await page.setViewportSize({ width: 320, height: 568 });
    assert.equal(await page.locator("[data-book]").count(), books.length);
    const batches = page.getByRole("radio", { name: "10문제씩", exact: true });
    const all = page.getByRole("radio", { name: "전체 한번에", exact: true });
    assert.equal(await batches.isChecked(), true);
    if (process.env.QUIZ_QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(
          process.env.QUIZ_QA_SCREENSHOTS,
          "quiz-library-320.png",
        ),
      });
    const passengerMistakes = [];
    for (const [id, title, belongs] of books) {
      const link = page.locator('[data-book="' + id + '"]');
      const pool = questions.filter(belongs);
      assert.match(await link.innerText(), new RegExp(pool.length + "문항"));
      await all.check();
      await link.click();
      assert.equal(await mascot.count(), 0);
      assert.equal(
        await page.locator(".license-quiz-header > span").innerText(),
        "1 / " + pool.length,
      );
      await button("문제집 목록으로").click();
      await batches.check();
      await link.click();
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      assert.equal(
        await page.locator(".license-quiz-header > span").innerText(),
        "1 / 10",
      );
      const seen = new Set();
      for (let position = 0; position < 10; position++) {
        const questionId = Number(
          (await page.locator(".license-quiz-meta").innerText()).match(
            /공식 문제 (\d+)번/,
          )[1],
        );
        const entry = questions.find((q) => q.id === questionId);
        assert.ok(belongs(entry));
        assert.equal(seen.has(questionId), false);
        seen.add(questionId);
        assert.equal(await button("정답 확인").isDisabled(), true);
        const options = page
          .getByRole("list", { name: "선택지" })
          .getByRole("button");
        const choices = entry.answer.slice();
        const wrong = position === 0 || (id === "passenger" && position === 1);
        if (wrong) {
          choices[0] =
            entry.options.findIndex((_, i) => !entry.answer.includes(i + 1)) +
            1;
          if (id === "passenger") passengerMistakes.push({ entry, choices });
        }
        for (const [i, choice] of choices.entries()) {
          await options.nth(choice - 1).click();
          if (i < choices.length - 1)
            assert.equal(await button("정답 확인").isDisabled(), true);
        }
        if (position === 0) {
          await tab("운전학원 비교").click();
          assert.equal(
            await page.locator(".license-quiz-round").isVisible(),
            false,
          );
          await tab("학과시험 문제집").click();
          assert.equal(
            await options.nth(choices[0] - 1).getAttribute("aria-pressed"),
            "true",
          );
          assert.match(
            await page.locator(".license-quiz-meta").innerText(),
            new RegExp("공식 문제 " + questionId + "번"),
          );
        }
        await button("정답 확인").click();
        const feedback = page.locator(".license-quiz-answer");
        assert.equal(
          await feedback.locator(".license-quiz-explain-chick").count(),
          1,
        );
        assert.deepEqual(
          await feedback.locator("p").allTextContents(),
          entry.explanation.split("\n"),
        );
        assert.equal(
          await feedback.locator("strong").innerText(),
          wrong
            ? "정답은 " +
                entry.answer.map((a) => a + "번").join(", ") +
                "이에요"
            : "정답이에요",
        );
        assert.equal(
          await feedback.evaluate((n) => n.scrollWidth > n.clientWidth),
          false,
        );
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
          false,
        );
        await button(position === 9 ? "결과 보기" : "다음 문제").click();
      }
      await page.getByRole("heading", { name: "연습을 마쳤어요!" }).waitFor();
      assert.match(
        await page.locator(".license-quiz-result").innerText(),
        new RegExp("10문제 중 " + (id === "passenger" ? 8 : 9) + "문제"),
      );
      assert.ok(
        await page.getByText("문제풀이 기록에 저장했어요.").isVisible(),
      );
      if (id === "mixed") {
        await button("다음 10문제 풀기").click();
        const nextId = Number(
          (await page.locator(".license-quiz-meta").innerText()).match(
            /공식 문제 (\d+)번/,
          )[1],
        );
        assert.ok(!seen.has(nextId));
        await button("문제집 목록으로").click();
      } else {
        await button("문제집 고르기").click();
      }
      assert.equal(
        await link.evaluate((n) => document.activeElement === n),
        true,
      );
      console.log(
        "PASS",
        title,
        pool.length,
        "source questions, 10 unique questions, answers, paragraphs, score and tab continuity",
      );
    }
    // Use the official PDF's multiline case. The previous extractor cut the legal explanation
    // off when its first numbered clause looked like the next question.
    const index = questions.findIndex((q) => q.id === 225);
    await page.evaluate(
      ({ index, size }) => {
        // Keep each Fisher–Yates step in place except the step that moves
        // question 225 into slot zero. StrictMode initializes the deck twice.
        const original = Math.random;
        let step = size - 1;
        Math.random = () => {
          const pick = step === index ? 0 : 0.999999;
          if (--step === 0) step = size - 1;
          return pick;
        };
        window.restoreQuizRandom = () => {
          Math.random = original;
        };
      },
      { index, size: questions.length },
    );
    await page.locator('[data-book="mixed"]').click();
    await page.getByText("공식 문제 225번", { exact: false }).waitFor();
    await page.evaluate(() => window.restoreQuizRandom());
    await page
      .getByRole("list", { name: "선택지" })
      .getByRole("button")
      .first()
      .click();
    await button("정답 확인").click();
    const feedback = page.locator(".license-quiz-answer");
    assert.ok((await feedback.locator("p").count()) >= 8);
    assert.match(await feedback.innerText(), /최고속도의 100분의 50/);
    await feedback.getByText(/다\. 눈이 20밀리미터/).scrollIntoViewIfNeeded();
    for (const size of [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      assert.ok(await feedback.evaluate((n) => n.scrollWidth <= n.clientWidth));
      const explanationChick = feedback.locator(".license-quiz-explain-chick");
      await explanationChick.evaluate((image) => image.decode());
      const art = await explanationChick.boundingBox();
      const finalLine = await feedback.locator("p").last().boundingBox();
      assert.ok(art.y >= finalLine.y + finalLine.height);
      assert.ok(art.x > finalLine.x + finalLine.width / 2);
      const footer = await button("다음 문제").boundingBox();
      assert.ok(footer && footer.y + footer.height <= size.height);
      if (process.env.QUIZ_QA_SCREENSHOTS) {
        await explanationChick.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(
            process.env.QUIZ_QA_SCREENSHOTS,
            "quiz-explanation-" + size.width + ".png",
          ),
        });
      }
    }
    await button("문제집 목록으로").click();
    await page.getByRole("heading", { name: "문제집 선택" }).waitFor();
    const openRecords = async () => {
      await button("문제풀이 기록").click();
      await page
        .getByRole("heading", { name: "문제풀이 기록", exact: true })
        .waitFor();
    };
    await openRecords();
    const recorded = page.locator(".license-practice-history-list li");
    assert.equal(await recorded.count(), books.length);
    assert.deepEqual(
      await recorded.locator("strong").allTextContents(),
      books.map(([, title]) => title).reverse(),
    );
    assert.deepEqual(
      await recorded.locator(".license-practice-score").allTextContents(),
      books
        .map(([id]) => (id === "passenger" ? "8 / 10 정답" : "9 / 10 정답"))
        .reverse(),
    );
    assert.equal(
      await recorded.locator("time[datetime]").count(),
      books.length,
    );
    if (process.env.QUIZ_QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(
          process.env.QUIZ_QA_SCREENSHOTS,
          "quiz-practice-history.png",
        ),
      });
    await page.reload();
    await button("로그인 없이 시작하기").click();
    await button("내 정보").click();
    assert.equal(await button("문제풀이 기록").count(), 0);
    await button("운전면허").click();
    await tab("학과시험 문제집").click();
    await openRecords();
    assert.equal(await recorded.count(), books.length);
    const passengerRound = recorded.filter({ hasText: "승용차 기본 연습" });
    await passengerRound.getByRole("button").click();
    const review = page.locator(".license-practice-review details");
    assert.equal(await review.count(), passengerMistakes.length);
    for (const [index, { entry, choices }] of passengerMistakes.entries()) {
      const question = review.nth(index);
      if (index) await question.locator("summary").click();
      assert.match(
        await question.locator("summary").innerText(),
        new RegExp("공식 문제 " + entry.id + "번"),
      );
      assert.deepEqual(
        await question.locator(".license-quiz-answer p").allTextContents(),
        entry.explanation.split("\n"),
      );
      for (const choice of choices)
        assert.match(
          await question
            .locator("li")
            .nth(choice - 1)
            .innerText(),
          /내 답/,
        );
      for (const answer of entry.answer)
        assert.match(
          await question
            .locator("li")
            .nth(answer - 1)
            .innerText(),
          /정답/,
        );
    }
    if (process.env.QUIZ_QA_SCREENSHOTS) {
      await page
        .getByRole("heading", { name: "오답 다시 보기" })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(
          process.env.QUIZ_QA_SCREENSHOTS,
          "quiz-round-review.png",
        ),
      });
    }
    await button("틀린 2문제 다시 풀기").click();
    const retryIds = [];
    for (const index of [0, 1]) {
      assert.equal(
        await page.locator(".license-quiz-header > span").innerText(),
        index + 1 + " / 2",
      );
      const id = Number(
        (await page.locator(".license-quiz-meta").innerText()).match(
          /공식 문제 (\d+)번/,
        )[1],
      );
      retryIds.push(id);
      const original = passengerMistakes.find(({ entry }) => entry.id === id);
      assert.ok(original);
      assert.equal(await button("정답 확인").isDisabled(), true);
      const options = page
        .getByRole("list", { name: "선택지" })
        .getByRole("button");
      for (const answer of original.entry.answer)
        await options.nth(answer - 1).click();
      await button("정답 확인").click();
      await button(index === 0 ? "다음 문제" : "결과 보기").click();
    }
    assert.deepEqual(
      new Set(retryIds),
      new Set(passengerMistakes.map(({ entry }) => entry.id)),
    );
    assert.match(
      await page.locator(".license-quiz-result").innerText(),
      /2문제 중 2문제를 맞혔어요/,
    );
    await button("오답 목록으로").click();
    assert.equal(await review.count(), 2);
    // Hardware/browser back moves from the round detail to its history list.
    await page.goBack();
    await page
      .getByRole("heading", { name: "문제풀이 기록", exact: true })
      .waitFor();
    assert.equal(await recorded.count(), books.length + 1);
    await recorded.filter({ hasText: "오답 연습" }).getByRole("button").click();
    assert.ok(await page.getByText("이 회차는 모두 맞혔어요.").isVisible());
    assert.equal(
      await page.getByRole("button", { name: /틀린.*다시 풀기/ }).count(),
      0,
    );

    const isolated = await page.evaluate(async () => {
      const { readLicensePractices, saveLicensePractice } =
        await import("/src/lib/licensePracticeHistory.ts");
      const account = (scope) => ({
        source: { kind: "native", accountScoped: true },
        getLocalHistoryScope: () => scope,
      });
      const guest = { source: { kind: "native" } };
      saveLicensePractice(
        { source: { kind: "mock" } },
        {
          bookTitle: "기존 회차",
          correct: 4,
          total: 5,
        },
      );
      saveLicensePractice(account("sample"), {
        bookTitle: "A",
        correct: 3,
        total: 5,
      });
      saveLicensePractice(account("sample:other"), {
        bookTitle: "B",
        correct: 4,
        total: 5,
      });
      saveLicensePractice(guest, { bookTitle: "공개", correct: 1, total: 5 });
      return [account("sample"), account("sample:other"), guest].map((source) =>
        readLicensePractices(source).entries.map((entry) => entry.bookTitle),
      );
    });
    assert.deepEqual(isolated, [["A"], ["B"], ["공개"]]);
    await button("이전 화면으로").click();
    await recorded.filter({ hasText: "기존 회차" }).getByRole("button").click();
    assert.ok(
      await page.getByText(/이 회차에는 점수만 저장돼 있어요/).isVisible(),
    );
    console.log(
      "PASS stored wrong questions, previous choices and explanations, focused retries and legacy scores",
    );
    console.log(
      "PASS completed rounds saved, incomplete practice excluded, reload persistence and account isolation",
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS official question 225 complete paragraphs and fixed action, 320×568 + 390×844",
    );
  } finally {
    await browser.close();
    await server.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
