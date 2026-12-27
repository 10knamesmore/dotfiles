(() => {
  const area = document.querySelector(".fcitx-scroll-area");
  const list = area.parentElement;
  const center = list.closest(".fcitx-panel-center");
  const render = window.fcitx.setCandidates;
  const keyAction = window.fcitx.scrollKeyAction;
  const SCROLLING = 2;
  const move = { duration: 150, easing: "cubic-bezier(.22, .65, .32, 1)" };
  const typing = { ...move, duration: 90 };
  const graphemes = new Intl.Segmenter();
  const fold = { duration: 240, easing: "cubic-bezier(.25, .1, .25, 1)" };
  let resize;
  let tail;
  let selected;
  let scrollFrame;
  let scrollTarget;

  function fitRow() {
    if (
      !area.childElementCount ||
      !list.matches(".fcitx-horizontal:not(.fcitx-horizontal-scroll)")
    ) {
      list.style.removeProperty("--mist-row-width");
      return;
    }
    const width = area.getBoundingClientRect().width;
    const target = parseFloat(list.style.getPropertyValue("--mist-row-width"));
    if (Math.abs(width - target) <= 4) return;
    list.style.setProperty("--mist-row-width", `${width}px`);
  }

  function highlight() {
    const item = area.querySelector(
      ".fcitx-highlighted .fcitx-candidate-inner",
    );
    if (
      item &&
      item === selected &&
      list.classList.contains("fcitx-horizontal-scroll")
    )
      return;
    selected = item;
    if (!item) {
      stopScroll();
      area.removeAttribute("data-mist");
      if (!area.childElementCount) {
        finishFold();
        fitRow();
      }
      return;
    }
    const origin = area.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    area.style.setProperty("--mist-scroll", `${area.scrollTop}px`);
    area.style.setProperty(
      "--mist-x",
      `${box.left - origin.left + area.scrollLeft}px`,
    );
    area.style.setProperty("--mist-y", `${box.top - origin.top}px`);
    area.style.setProperty("--mist-width", `${box.width}px`);
    area.style.setProperty("--mist-height", `${box.height}px`);
    area.toggleAttribute("data-mist", true);
  }

  function stopScroll() {
    if (!scrollFrame) return;
    cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
    area.style.removeProperty("--mist-shift");
  }

  function rowLabels() {
    return [...area.querySelectorAll(".fcitx-highlighted-row .fcitx-label")];
  }

  // CSS shortens a running transition when a key reverses its direction.
  function highlightTiming(property, fallback) {
    const transition = area
      .getAnimations({ subtree: true })
      .find(
        (animation) =>
          animation.transitionProperty === property &&
          animation.effect.target === area,
      );
    return transition?.effect.getTiming() ?? fallback;
  }

  function moveLabels(previous) {
    const labels = rowLabels();
    if (labels[0] === previous[0]?.label) return;
    for (const { label } of previous) {
      for (const animation of label.getAnimations()) animation.cancel();
    }
    const targets = labels.map((label) => label.getBoundingClientRect());
    const timing = highlightTiming("transform", move);
    for (const { label, text, opacity } of previous.slice(labels.length)) {
      // Fcitx replaces the old row's numbers with zero before returning from keyAction.
      label.textContent = text;
      label.animate(
        { opacity: [opacity, 0] },
        { ...timing, id: "mist-fade-out" },
      );
    }
    for (const [i, label] of labels.entries()) {
      const from = previous[i];
      const fading = label
        .getAnimations()
        .find((animation) => animation.id === "mist-fade-out");
      const opacity = fading ? getComputedStyle(label).opacity : 0;
      fading?.cancel();
      if (!from) {
        label.animate({ opacity: [opacity, 1] }, timing);
        continue;
      }
      const dx = from.box.left - targets[i].left;
      const dy = from.box.top - targets[i].top;
      if (dx || dy)
        label.animate(
          { transform: [`translate(${dx}px, ${dy}px)`, "none"] },
          timing,
        );
    }
  }

  function scrollKeyAction(action) {
    const previous = rowLabels().map((label) => ({
      label,
      text: label.textContent,
      opacity: getComputedStyle(label).opacity,
      box: label.getBoundingClientRect(),
    }));
    const from = area.scrollTop;
    // Let Fcitx navigate from the last key's destination, even during key repeat.
    if (scrollFrame) {
      stopScroll();
      area.scrollTop = scrollTarget;
    }
    keyAction(action);
    highlight();
    moveLabels(previous);
    scrollTarget = area.scrollTop;
    if (from === scrollTarget) return;

    const start = performance.now();
    function step() {
      const progress = Math.min(1, (performance.now() - start) / move.duration);
      area.scrollTop =
        scrollTarget + (from - scrollTarget) * (1 - progress) ** 3;
      if (progress === 1) {
        stopScroll();
        return;
      }
      // Keep the highlight and number keys at their final viewport positions.
      area.style.setProperty(
        "--mist-shift",
        `${area.scrollTop - scrollTarget}px`,
      );
      scrollFrame = requestAnimationFrame(step);
    }
    step();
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

  function rowLayout() {
    return Array.from(area.querySelectorAll(".fcitx-text"), (node) => {
      const box = node.getBoundingClientRect();
      const inner = node.parentElement;
      return {
        node,
        text: node.textContent,
        left: box.left,
        room: inner.getBoundingClientRect().right - box.left,
      };
    });
  }

  function animateRow(previous, pagingLeft) {
    const current = rowLayout();
    highlight();
    const timing = highlightTiming("width", typing);
    const backward = current[0].text.length < previous[0].text.length;
    const shift = `translateY(${backward ? -2.5 : 2.5}px)`;
    const incoming = [];
    for (const [i, word] of current.entries()) {
      const old = previous[i];
      if (word.text === old?.text) continue;
      let prefix = "";
      const parts = [];
      for (const { segment } of graphemes.segment(word.text)) {
        if (!parts.length && old?.text.startsWith(prefix + segment)) {
          prefix += segment;
          continue;
        }
        const span = document.createElement("span");
        span.style.display = "inline-block";
        span.textContent = segment;
        parts.push(span);
        incoming.push({ span, word, old });
      }
      word.node.replaceChildren(prefix, ...parts);
    }

    // Keyframe offsets share the highlight's eased progress. Wait for each
    // glyph to fit before fading it in, including multi-codepoint emoji.
    for (const { span, word, old } of incoming) {
      const right = span.getBoundingClientRect().right - word.left;
      const frames = [{ transform: shift, opacity: 0.56 }];
      if (old && right > old.room && word.room > old.room) {
        const growth = word.room - old.room;
        const start = Math.min(1, (right - old.room) / growth);
        frames[0].opacity = 0;
        frames.push(
          { offset: start, opacity: 0 },
          { offset: Math.min(1, start + 6 / growth), opacity: 1 },
        );
      }
      frames.push({ transform: "none", opacity: 1 });
      span.animate(frames, timing);
    }

    for (const [i, word] of current.entries()) {
      if (!previous[i]) continue;
      const dx = previous[i].left - word.left;
      if (!dx) continue;
      for (const child of word.node.parentElement.children) {
        child.animate({ transform: [`translateX(${dx}px)`, "none"] }, timing);
      }
    }
    const paging = area.querySelector(".fcitx-paging");
    if (paging && pagingLeft !== undefined) {
      const dx = pagingLeft - paging.getBoundingClientRect().left;
      paging.animate({ transform: [`translateX(${dx}px)`, "none"] }, timing);
    }
  }

  function finishFold() {
    resize?.cancel();
    resize = null;
    tail?.remove();
    tail = null;
    list.removeAttribute("data-mist-fold");
    list.style.removeProperty("--mist-target");
    center.style.removeProperty("--mist-panel-top");
  }

  function setCandidates(...args) {
    const [candidates, , , , , state, start] = args;
    const wasOpen = list.classList.contains("fcitx-horizontal-scroll");
    const opening = state === SCROLLING;
    if (!opening || start) stopScroll();
    if (wasOpen === opening || !candidates.length || !area.childElementCount) {
      const row =
        !opening &&
        candidates.length &&
        list.classList.contains("fcitx-horizontal")
          ? rowLayout()
          : [];
      const changed =
        row.length > 0 &&
        (row.length !== candidates.length ||
          row.some((word, i) => word.text !== candidates[i].text));
      const pagingLeft = changed
        ? area.querySelector(".fcitx-paging")?.getBoundingClientRect().left
        : undefined;
      area.toggleAttribute("data-mist-typing", changed);
      if (!opening || start) finishFold();
      render(...args);
      fitRow();
      if (changed) animateRow(row, pagingLeft);
      return;
    }

    area.removeAttribute("data-mist-typing");
    const before = list.getBoundingClientRect();
    const previous = visibleWords(before);
    finishFold();
    render(...args);
    fitRow();
    const after = list.getBoundingClientRect();
    const current = visibleWords(after);
    if (!current.length) return;

    center.style.setProperty(
      "--mist-panel-top",
      `${center.getBoundingClientRect().top}px`,
    );
    list.style.setProperty("--mist-target", `${after.width}px`);
    list.toggleAttribute("data-mist-fold", true);
    const size = (box) => ({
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
      const same =
        from &&
        from.y < after.height &&
        from.node.textContent === node.textContent;
      const inner = node.parentElement;
      if (same && y < before.height) {
        const dx = from.x - x;
        for (const child of inner.children) {
          child.animate({ transform: [`translateX(${dx}px)`, "none"] }, fold);
        }
      } else {
        inner.animate(
          { opacity: [0, 1] },
          opening ? fold : { delay: 130, duration: 110, fill: "backwards" },
        );
      }
    }
    area.querySelector(".fcitx-paging")?.animate({ opacity: [0, 1] }, fold);
    highlight();
  }

  const observer = new MutationObserver(highlight);
  window.fcitx.pluginManager.register({
    load() {
      window.fcitx.setCandidates = setCandidates;
      window.fcitx.scrollKeyAction = scrollKeyAction;
      area.addEventListener("wheel", stopScroll);
      observer.observe(area, {
        subtree: true,
        childList: true,
        attributeFilter: ["class"],
      });
      highlight();
    },
    unload() {
      window.fcitx.setCandidates = render;
      window.fcitx.scrollKeyAction = keyAction;
      area.removeEventListener("wheel", stopScroll);
      stopScroll();
      observer.disconnect();
      finishFold();
      list.style.removeProperty("--mist-row-width");
      area.removeAttribute("data-mist");
      area.removeAttribute("data-mist-typing");
      for (const key of ["scroll", "x", "y", "width", "height"])
        area.style.removeProperty(`--mist-${key}`);
    },
  });
})();
