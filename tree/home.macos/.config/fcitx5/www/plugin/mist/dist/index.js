(() => {
  const area = document.querySelector(".fcitx-scroll-area");
  const list = area.parentElement;
  const render = window.fcitx.setCandidates;
  const SCROLLING = 2;
  const fold = { duration: 240, easing: "cubic-bezier(.25, .1, .25, 1)" };
  let resize;
  let tail;

  function fitRow() {
    if (!area.childElementCount || !list.matches(".fcitx-horizontal:not(.fcitx-horizontal-scroll)")) {
      list.style.removeProperty("--mist-row-width");
      return;
    }
    const width = area.getBoundingClientRect().width;
    const target = parseFloat(list.style.getPropertyValue("--mist-row-width"));
    if (Math.abs(width - target) <= 4) return;
    list.style.setProperty("--mist-row-width", `${width}px`);
  }

  function highlight() {
    const item = area.querySelector(".fcitx-highlighted .fcitx-candidate-inner");
    if (!item) {
      area.removeAttribute("data-mist");
      if (!area.childElementCount) {
        finishFold();
        fitRow();
      }
      return;
    }
    const origin = area.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    area.style.setProperty("--mist-x", `${box.left - origin.left + area.scrollLeft}px`);
    area.style.setProperty("--mist-y", `${box.top - origin.top + area.scrollTop}px`);
    area.style.setProperty("--mist-width", `${box.width}px`);
    area.style.setProperty("--mist-height", `${box.height}px`);
    area.dataset.mist = "";
  }

  function visibleWords(bounds) {
    const words = [];
    for (const node of area.querySelectorAll(".fcitx-text")) {
      const box = node.getBoundingClientRect();
      if (box.top >= bounds.bottom) break;
      if (box.bottom <= bounds.top) continue;
      words.push({ node, x: box.left - bounds.left, y: box.top - bounds.top });
    }
    return words;
  }

  function finishFold() {
    resize?.cancel();
    resize = null;
    tail?.remove();
    tail = null;
    list.removeAttribute("data-mist-fold");
    list.style.removeProperty("--mist-target");
  }

  function setCandidates(...args) {
    const [candidates, , , , , state, start] = args;
    const wasOpen = list.classList.contains("fcitx-horizontal-scroll");
    const opening = state === SCROLLING;
    if (wasOpen === opening || !candidates.length || !area.childElementCount) {
      if (!opening || start) finishFold();
      render(...args);
      fitRow();
      return;
    }

    const before = list.getBoundingClientRect();
    const previous = visibleWords(before);
    finishFold();
    if (area.scrollTop && area.hasAttribute("data-mist")) {
      const pos = new DOMMatrixReadOnly(getComputedStyle(area, "::before").transform);
      area.dataset.mist = "reset";
      area.style.setProperty("--mist-y", `${pos.m42 - area.scrollTop}px`);
    }
    render(...args);
    fitRow();
    const after = list.getBoundingClientRect();
    const current = visibleWords(after);
    if (!current.length) return;

    list.style.setProperty("--mist-target", `${after.width}px`);
    list.toggleAttribute("data-mist-fold", true);
    const size = box => ({
      width: `${box.width}px`,
      height: `${box.height}px`,
      maxBlockSize: `${box.height}px`,
    });
    resize = list.animate([size(before), size(after)], fold);
    resize.onfinish = finishFold;

    if (!opening) {
      tail = document.createElement("div");
      tail.className = "mist-tail";
      for (const { node, x, y } of previous) {
        if (y < after.height) continue;
        node.style.left = `${x}px`;
        node.style.top = `${y}px`;
        tail.append(node);
      }
      list.append(tail);
      tail.animate({ opacity: [1, 0] }, { ...fold, fill: "forwards" });
    }

    for (const [i, { node, x, y }] of current.entries()) {
      const from = previous[i];
      const same = from && from.y < after.height && from.node.textContent === node.textContent;
      const inner = node.parentElement;
      if (same && y < before.height) {
        const dx = from.x - x;
        for (const child of inner.children) {
          child.animate({ transform: [`translateX(${dx}px)`, "none"] }, fold);
        }
      } else {
        inner.animate({ opacity: [0, 1] }, opening ? fold : { delay: 130, duration: 110, fill: "backwards" });
      }
    }
    area.querySelector(".fcitx-paging")?.animate({ opacity: [0, 1] }, fold);
    highlight();
  }

  const observer = new MutationObserver(highlight);
  window.fcitx.pluginManager.register({
    load() {
      window.fcitx.setCandidates = setCandidates;
      observer.observe(area, { subtree: true, childList: true, attributeFilter: ["class"] });
      highlight();
    },
    unload() {
      window.fcitx.setCandidates = render;
      observer.disconnect();
      finishFold();
      list.style.removeProperty("--mist-row-width");
      area.removeAttribute("data-mist");
      for (const key of ["x", "y", "width", "height"]) area.style.removeProperty(`--mist-${key}`);
    },
  });
})();
