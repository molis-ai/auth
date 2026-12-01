import assert from "node:assert/strict";

const selectedControls = [
  ".pa-filter-pill.is-active", ".pa-cat-btn.is-active", ".pt-filter-pill.is-active",
  ".pt-tenant-item.is-active", ".tm-filter-pill.is-active", ".app-rail-item[aria-current]",
  ".pu-user-item[aria-current]", ".tenant-choice.selected",
];

const hoverPaint = `element => {
  const style = getComputedStyle(element);
  const rgb = color => (color.match(/[\\d.]+/g) ?? []).slice(0, 3).map(Number);
  const luminance = color => rgb(color).map(value => {
    const channel = value / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  }).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
  const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
  return { color: style.color, background: style.backgroundColor, rgb: rgb(style.backgroundColor),
    border: style.borderColor, shadow: style.boxShadow, cursor: style.cursor,
    cells: Array.from(element.cells ?? [], cell => getComputedStyle(cell).backgroundColor),
    contrast: (values[0] + .05) / (values[1] + .05),
    overlay: style.backgroundImage.includes("linear-gradient") || style.filter.includes("brightness"),
    opacity: Number(style.opacity) };
}`;

export async function assertStateHover(page, selector, kind = "selected") {
  const expression = `document.querySelector(${JSON.stringify(selector)})`;
  const point = await page.evaluate(`(() => {
    const element = ${expression};
    element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const { left, right, top, bottom } = element.getBoundingClientRect();
    for (const x of [Math.max(0, left) + 12, (Math.max(0, left) + Math.min(innerWidth, right)) / 2]) {
      const y = (Math.max(0, top) + Math.min(innerHeight, bottom)) / 2;
      if (element.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return null;
  })()`);
  assert.ok(point, selector + " is hit-testable");
  async function snapshot() {
    return page.evaluate(`(async () => {
      const element = ${expression};
      await new Promise(resolve => requestAnimationFrame(resolve));
      await Promise.allSettled(element.getAnimations({ subtree: true })
        .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
      return (${hoverPaint})(element);
    })()`);
  }
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  const before = await snapshot();
  await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  assert.equal(await page.evaluate(`${expression}.matches(":hover")`), true, selector);
  const after = await snapshot();
  assert.equal(after.overlay, false, selector);
  if (kind === "urgent") {
    assert.match(before.shadow, /rgb\(217, 130, 43\).*inset|inset.*rgb\(217, 130, 43\)/);
    assert.equal(after.shadow, before.shadow);
  } else if (kind === "status") {
    assert.notEqual(after.cursor, "pointer", selector);
    assert.equal(after.background, before.background, selector);
    assert.deepEqual(after.cells, before.cells, selector);
  } else if (kind === "role-column") {
    assert.ok(before.cells.includes("rgb(246, 248, 253)"), selector);
    assert.ok(after.cells.includes("rgb(237, 241, 251)"), selector);
    assert.ok(after.cells.includes("rgb(250, 250, 252)"), selector);
  } else if (kind === "locked-role") {
    assert.equal(after.cursor, "not-allowed", selector);
    assert.equal(after.color, before.color, selector);
  } else if (kind === "team" || kind === "danger") {
    const [red, green, blue] = after.rgb;
    assert.ok(kind === "team" ? blue > green && green > red : red > blue && red > green, `${selector} ${after.background}`);
    assert.equal(after.border, after.background);
    assert.equal(after.opacity, 1);
    assert.ok(after.contrast >= 4.5, `${selector} contrast ${after.contrast}`);
  } else {
    for (const property of ["background", "color", "border", "shadow", "cells"]) {
      assert.deepEqual(after[property], before[property], `${selector} ${property}`);
    }
    if (selector.includes("filter-pill")) assert.ok(after.contrast >= 4.5, `${selector} contrast ${after.contrast}`);
  }
  return { before, after };
}

export async function pressKey(page, key, code) {
  for (const type of ["keyDown", "keyUp"]) {
    await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
  }
}

export async function assertVisibleFocus(page, selector) {
  const target = `document.querySelector(${JSON.stringify(selector)})`;
  await page.wait(`document.activeElement === ${target}`);
  assert.ok(await page.evaluate(`(() => {
    const element = ${target};
    const style = getComputedStyle(element);
    return element.matches(":focus-visible") && ((style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== "none");
  })()`), selector + " has keyboard focus feedback");
}

export async function tabTo(page, selector, limit = 30) {
  for (let i = 0; i <= limit; i++) {
    if (await page.evaluate(`document.activeElement?.matches(${JSON.stringify(selector)})`)) {
      await assertVisibleFocus(page, selector);
      return;
    }
    await pressKey(page, "Tab", 9);
  }
  assert.fail(selector + " was not reached by Tab");
}

const primary = [
  ".entry-primary", ".security-primary-btn", ".is-bind-primary", ".tm-primary",
  ".pending-primary", ".pt-btn-primary", ".app-button.is-primary", ".pu-button.is-primary",
  ".billing-action-primary", ".billing-primary", ".role-policy-primary",
].join(",");

// Inspect the visible, hit-testable controls from each cold route. Screens with a
// dialog or overflowing table have additional checks in the product-specific flows.
export async function checkConsoleInteractions(page) {
  const targets = await page.evaluate(`(() => {
    const controls = "button:enabled,a[href],input:enabled,select:enabled,textarea:enabled,summary,[tabindex='0']";
    return [...document.querySelectorAll(controls)].flatMap((element, index) => {
      const r = element.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || element.matches("[aria-disabled=true]")) return [];
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || !element.contains(document.elementFromPoint(x,y))) return [];
      return [{x,y,index,name:element.className || element.tagName}];
    });
  })()`);
  const checked = { hover: 0, focus: 0, primary: 0, selected: 0, failures: [] };
  for (const target of targets) {
    await page.command("Input.dispatchMouseEvent", {type:"mouseMoved", x:target.x, y:target.y});
    const state = await page.evaluate(`(() => {
      const element = [...document.querySelectorAll("button:enabled,a[href],input:enabled,select:enabled,textarea:enabled,summary,[tabindex='0']")][${target.index}];
      if (!element?.matches(":hover")) return null;
      const css = getComputedStyle(element);
      const luminance = color => color.match(/[0-9]+(?:\\.[0-9]+)?/g).slice(0,3).map(value => {
        const channel = Number(value) / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel+.055)/1.055)**2.4;
      }).reduce((total,value,i) => total + value*[.2126,.7152,.0722][i],0);
      const ratio = [luminance(css.color),luminance(css.backgroundColor)].sort((a,b)=>b-a);
      return { overlay:css.backgroundImage.includes("linear-gradient") || css.filter.includes("brightness"),
        primary: element.matches(${JSON.stringify(primary)}) && !css.backgroundColor.endsWith(", 0)"),
        contrast: (ratio[0]+.05)/(ratio[1]+.05), opacity: Number(css.opacity), info: element.matches(".info-tip-trigger"),
        cursor: css.cursor };
    })()`);
    if (!state) continue;
    checked.hover++;
    if (state.primary) checked.primary++;
    if (state.overlay || (state.primary && (state.contrast < 4.5 || state.opacity < 1)) ||
      (state.info && state.cursor !== "help")) checked.failures.push({control:target.name, ...state});
  }
  for (let i = 0; i < Math.min(targets.length, 12); i++) {
    await page.command("Input.dispatchKeyEvent", {type:"keyDown", key:"Tab", code:"Tab", windowsVirtualKeyCode:9});
    await page.command("Input.dispatchKeyEvent", {type:"keyUp", key:"Tab", code:"Tab", windowsVirtualKeyCode:9});
    const focused = await page.evaluate(`(() => {
      const element = document.activeElement;
      if (!element || element === document.body || !element.matches(":focus-visible")) return null;
      const css = getComputedStyle(element);
      return {control:element.className || element.tagName, visible:(css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0)
        || css.boxShadow !== "none"};
    })()`);
    if (!focused) continue;
    checked.focus++;
    if (!focused.visible) checked.failures.push({focus:focused.control});
  }
  for (const selector of selectedControls) {
    if (!await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)) continue;
    try {
      await assertStateHover(page, selector);
      checked.selected++;
    } catch (error) {
      checked.failures.push({ control: selector, error: error.message });
    }
  }
  return checked;
}
