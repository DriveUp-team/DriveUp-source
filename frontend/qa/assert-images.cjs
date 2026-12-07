const assert = require("node:assert/strict");

// Existing UI-flow checks must fail on missing artwork, even when the text still works.
module.exports = async function assertImages(page) {
  const failures = await page.evaluate(async () => {
    const failures = [];
    for (const image of document.images) {
      try {
        await image.decode();
        if (!image.naturalWidth || !image.naturalHeight)
          throw Error("empty image");
      } catch {
        failures.push(new URL(image.src).pathname);
      }
    }
    for (const sprite of document.querySelectorAll(".chick-sprite")) {
      const background = getComputedStyle(sprite).backgroundImage;
      const url = /^url\(["']?(.*?)["']?\)$/.exec(background)?.[1];
      if (!url) {
        failures.push("missing chick sprite background");
        continue;
      }
      const image = new Image();
      image.src = url;
      try {
        await image.decode();
      } catch {
        failures.push(new URL(url, location.href).pathname);
      }
    }
    return failures;
  });
  assert.deepEqual(
    failures,
    [],
    "Every image and animated chick sprite must decode",
  );
};
