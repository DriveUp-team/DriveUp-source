const assert = require("node:assert/strict");

// Verify hit areas and the distinct button treatments used by the original screens.
module.exports = async function assertActionSurfaces(page) {
  const issues = await page.evaluate(() => {
    const errors = [];
    for (const el of document.querySelectorAll("button, summary, a[href]")) {
      if (el.matches(".sr-only:not(:focus)")) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const css = getComputedStyle(el);
      if (css.visibility === "hidden" || css.display === "none") continue;
      const label = (
        el.getAttribute("aria-label") ||
        el.textContent ||
        el.tagName
      ).trim();
      const role = el.dataset.action;
      if (!role) {
        errors.push(label + ": unclassified action");
        continue;
      }
      if (el.matches(".modern-home .quick-places button")) {
        if (Math.abs(box.height - 29) > 0.5)
          errors.push(
            label + ": unexpected shortcut height (" + box.height + ")",
          );
      } else if (box.height + 0.5 < 44) {
        errors.push(label + ": small target (" + box.height + ")");
      }
      if (!el.matches(":active")) {
        if (el.matches(".social-login") && !css.boxShadow.includes("inset"))
          errors.push(label + ": missing login button bevel");
        if (
          el.matches(
            ".modern-home .quick-places button, .home-locate, .search-chip",
          ) &&
          css.boxShadow === "none"
        )
          errors.push(label + ": missing surface shadow");
        if (
          el.matches(".home-start-card .primary-action:not(:disabled)") &&
          css.boxShadow !== "none"
        )
          errors.push(label + ": home action should be flat");
      }
      if (box.width > window.innerWidth + 1)
        errors.push(label + ": wider than viewport");
    }
    return errors;
  });
  assert.deepEqual(issues, []);
};
