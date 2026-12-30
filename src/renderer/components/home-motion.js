// The animation belongs to the overview, not to the service refresh cycle.
const homeMotion = (() => {
  const enabledKey = 'dafiyu.homeParticles',
    styleKey = 'dafiyu.homeEffect';
  const styles = ['fish', 'bubbles', 'petals'];
  let enabled = true,
    style = 'fish',
    scene = null;
  try {
    enabled = localStorage.getItem(enabledKey) !== '0';
    const saved = localStorage.getItem(styleKey);
    if (styles.includes(saved)) style = saved;
  } catch {}

  function setControls(view) {
    const toggle = view.querySelector('#cfg-home-particles');
    if (!toggle) return;
    toggle.checked = enabled;
    const choices = view.querySelector('#cfg-home-effects');
    choices.disabled = !enabled;
    for (const input of choices.querySelectorAll('input')) input.checked = input.value === style;
  }
  function change(input) {
    if (input.id === 'cfg-home-particles') enabled = input.checked;
    else if (input.name === 'home-effect' && styles.includes(input.value)) style = input.value;
    else return false;
    setControls(input.closest('.appearance-card'));
    try {
      localStorage.setItem(enabledKey, enabled ? '1' : '0');
      localStorage.setItem(styleKey, style);
    } catch {
      toast('本次设置已生效，无法保存到本机。');
    }
    return true;
  }
  function clear() {
    scene?.dispose();
    scene = null;
  }
  function sync(view, eco) {
    if (view.dataset.page === 'config') setControls(view);
    const field =
      enabled && view.dataset.page === 'overview' && view.querySelector('.overview-banner.is-ok .home-current');
    if (!field) {
      clear();
      return;
    }
    if (scene && scene.eco === eco && scene.style === style) {
      field.replaceWith(scene.field);
      return;
    }
    clear();
    scene = mount(view, field, style, eco);
  }

  function mount(view, field, style, eco) {
    const main = view.parentElement;
    const listeners = new AbortController();
    const signal = listeners.signal;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const on = (node, event, handler) => node.addEventListener(event, handler, { signal, passive: true });
    field.dataset.effect = style;
    const sea = eco ? null : makeBackdrop(main, style);
    if (style === 'bubbles') {
      addBubbles(field, eco);
    } else {
      field.replaceChildren();
    }
    const stopPointer = bindBubbles(view, field, sea, reduced, on);
    const stopCanvas = style === 'bubbles' ? null : animate(field, style, eco, reduced, on);
    return {
      style,
      eco,
      field,
      dispose() {
        listeners.abort();
        stopPointer?.();
        stopCanvas?.();
        sea?.remove();
      },
    };
  }
  function homeSpecks(points) {
    // Positions are percentages. Offset each cycle by the document clock so
    // replacing the overview on a status refresh does not reset the scene.
    const clock = (document.timeline?.currentTime || 0) / 1000;
    return points
      .map(([x, y, size, kind], i) => {
        const seconds = 7 + ((i * 5) % 11);
        const delay = -((clock + i * 3.71) % (seconds * 2)).toFixed(3);
        return `<i class="${kind || 'mote'}" style="left:${x}%;top:${y}%;width:${size}px;--sway:${i % 2 ? 9 : -8}px;animation-duration:${seconds}s;animation-delay:${delay}s"></i>`;
      })
      .join('');
  }

  function makeBackdrop(main, style) {
    const sea = document.createElement('div');
    sea.id = 'home-sea';
    sea.className = 'home-specks';
    sea.setAttribute('aria-hidden', 'true');
    sea.innerHTML = homeSpecks([
      [1, 24, 4],
      [98.6, 33, 6, 'pearl'],
      [0.7, 56, 5, 'shine'],
      [98.7, 71, 4],
      [6, 92, 6, 'pearl'],
      [14, 97, 3],
      [22, 86, 4],
      [31, 94, 8, 'shine'],
      [37, 92, 3],
      [48, 98, 5],
      [57, 87, 9, 'pearl'],
      [60, 89, 3],
      [72, 94, 4],
      [81, 90, 6, 'shine'],
      [94, 96, 8, 'pearl'],
    ]);
    sea.dataset.effect = style;
    main.prepend(sea);
    return sea;
  }
  function addBubbles(field, eco) {
    const points = [
      [9, 62, 5],
      [17, 34, 11, 'pearl'],
      [28, 69, 8, 'shine'],
      [36, 43, 4],
      [49, 56, 17, 'pearl'],
      [57, 22, 5],
      [66, 43, 10, 'shine'],
      [75, 68, 5],
      [87, 28, 10, 'pearl'],
      [4, 28, 3],
      [19, 78, 4],
      [24, 46, 3],
      [33, 23, 6, 'pearl'],
      [41, 81, 4],
      [46, 33, 3],
      [53, 70, 6, 'pearl'],
      [62, 77, 3],
      [70, 27, 4],
      [79, 45, 7, 'pearl'],
      [84, 79, 3],
      [92, 60, 6, 'shine'],
      [96, 39, 3],
    ];
    field.insertAdjacentHTML('beforeend', homeSpecks(eco ? points.slice(0, 9) : points));
  }
  function bindBubbles(view, field, sea, reduced, on) {
    const groups = [sea, field.dataset.effect === 'bubbles' ? field : null].filter(Boolean);
    if (!groups.length) return;
    const fields = groups.map((el) => ({
      el,
      wave: el.querySelector('svg'),
      dots: Array.from(el.querySelectorAll('i'), (node) => ({
        node,
        x: parseFloat(node.style.left) / 100,
        y: parseFloat(node.style.top) / 100,
        size: Math.min(12, parseFloat(node.style.width)),
        dx: 0,
        dy: 0,
        k: 0,
      })),
      dx: 0,
      dy: 0,
    }));
    let frame = 0,
      pointer = null,
      last = 0;
    function stop() {
      return document.hidden || reduced.matches;
    }
    function schedule() {
      if (!frame && !stop()) frame = requestAnimationFrame(update);
    }
    function update(now) {
      frame = 0;
      if (stop()) {
        last = 0;
        return;
      }
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.008;
      last = now;
      let moving = false;
      const rects = fields.map((f) => f.el.getBoundingClientRect());
      for (const [index, f] of fields.entries()) {
        const rect = rects[index];
        const enabled = pointer && rect.width && rect.height;
        const x = enabled ? pointer.x - rect.left : 0,
          y = enabled ? pointer.y - rect.top : 0;
        const clamp = (v) => Math.max(-1, Math.min(1, v));
        const rx = enabled ? clamp((x * 2) / rect.width - 1) : 0,
          ry = enabled ? clamp((y * 2) / rect.height - 1) : 0;
        if (f.wave) {
          const k = -Math.expm1(-dt * 6);
          f.dx += (rx * 11 - f.dx) * k;
          f.dy += (ry * 5 - f.dy) * k;
          if (Math.abs(f.dx - rx * 11) + Math.abs(f.dy - ry * 5) > 0.02) moving = true;
          else {
            f.dx = rx * 11;
            f.dy = ry * 5;
          }
          f.wave.style.translate = f.dx + 'px ' + f.dy + 'px';
        }
        for (const dot of f.dots) {
          const dx = dot.x * rect.width - x,
            dy = dot.y * rect.height - y;
          const dist = Math.hypot(dx, dy);
          const near = enabled ? Math.max(0, 1 - dist / (f.wave ? 125 : 155)) : 0;
          const push = (20 * near * near) / Math.sqrt(324 + dist * dist);
          const k = -Math.expm1(-dt * (enabled ? 12 + dot.size * 0.42 : 6));
          const goalX = rx * dot.size + dx * push,
            goalY = ry * dot.size * 0.55 + dy * push;
          const diff = Math.abs(dot.dx - goalX) + Math.abs(dot.dy - goalY) + Math.abs(dot.k - near);
          if (diff > 0.02) {
            moving = true;
            dot.dx += (goalX - dot.dx) * k;
            dot.dy += (goalY - dot.dy) * k;
            dot.k += (near - dot.k) * k;
          } else {
            dot.dx = goalX;
            dot.dy = goalY;
            dot.k = near;
          }
          dot.node.style.translate = dot.dx.toFixed(3) + 'px ' + dot.dy.toFixed(3) + 'px';
          dot.node.style.scale = (1 + 0.15 * dot.k).toFixed(4);
        }
      }
      if (moving) schedule();
      else last = 0;
    }
    function cancel() {
      cancelAnimationFrame(frame);
      frame = last = 0;
    }
    function reset() {
      pointer = null;
      if (stop()) cancel();
      else schedule();
    }
    const main = view.parentElement;
    on(main, 'pointermove', (event) => {
      if (stop() || event.pointerType === 'touch') return;
      pointer = { x: event.clientX, y: event.clientY };
      schedule();
    });
    on(main, 'pointerleave', reset);
    on(main, 'pointercancel', reset);
    on(window, 'blur', reset);
    on(window, 'resize', schedule);
    on(document, 'visibilitychange', reset);
    on(reduced, 'change', reset);
    on(view, 'scroll', schedule);
    return cancel;
  }
  function animate(field, style, eco, reduced, on) {
    const art = document.createElement('canvas');
    const ctx = art.getContext('2d');
    if (!ctx) {
      delete field.dataset.effect;
      return;
    }
    field.append(art);
    let w = 0,
      H = 0,
      dt = 0,
      time = 0,
      stamp = 0,
      request = 0,
      light = true,
      visible = false;
    const h = document.documentElement;
    let mx = 0,
      my = 0,
      tx = 0,
      ty = 0,
      active = false,
      power = 0,
      wind = 0;
    let seed = 321;
    function rand() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    const pts = Array.from({ length: 61 }, () => [rand(), rand(), rand(), rand()]);
    const school =
      style === 'fish'
        ? [
            [0.14, 0.62, 0.64],
            [0.24, 0.32, 0.83],
            [0.32, 0.67, 0.57],
            [0.47, 0.49, 1.06],
            [0.6, 0.24, 0.7],
            [0.67, 0.73, 0.87],
            [0.79, 0.48, 0.55],
            [0.87, 0.67, 0.49],
          ]
            .filter((_, i) => !eco || ![2, 4, 7].includes(i))
            .map(([x, y, k], i) => ({ x, y, k, a: i % 3 === 0 ? 3.25 : -0.12 }))
        : [];
    const TAU = 2 * Math.PI,
      { sin, cos, abs } = Math;
    function circle(x, y, r, c) {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
    function glow(x, y, r, color) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color);
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    // Steering and tail beats follow elapsed time, independent of the display rate.
    const wakes = [];
    function swim(step) {
      for (const f of school) {
        if (!Number.isFinite(f.px)) {
          f.px = f.x * w;
          f.py = f.y * H;
          f.beat = f.x * 21;
          f.speed = 15;
          f.turn = 0;
          f.interest = 0;
        }
      }
      const reach = Math.min(w * 0.52, 295);
      for (const [i, f] of school.entries()) {
        const dist = Math.hypot(mx - f.px, my - f.py);
        const attraction = power * Math.exp(-((dist / (reach || 1)) ** 2));
        f.interest += (attraction - f.interest) * (1 - Math.exp(-step * (4 + i * 0.44)));
        const wander = time * (0.38 + i * 0.022) + i * 1.81;
        const phase = i * 2.4 + time * 0.48;
        const bx = f.x * w + Math.min(74, w * 0.095) * sin(wander);
        const by = f.y * H + H * 0.15 * cos(wander * 1.18);
        const pull = Math.min(0.96, f.interest * 1.17);
        const aimX = bx + (mx + cos(phase) * (38 + 2 * i) - bx) * pull;
        const aimY = by + (my + sin(phase) * (20 + i) - by) * pull;
        const pad = Math.min(H * 0.25, w * 0.18, 30);
        const goalX = Math.max(pad, Math.min(w - pad, aimX));
        const goalY = Math.max(pad, Math.min(H - pad, aimY));
        let dx = goalX - f.px,
          dy = (goalY - f.py) * 1.23;
        for (const other of school) {
          if (other === f) continue;
          const u = f.px - other.px,
            v = f.py - other.py,
            d = Math.max(1, Math.hypot(u, v));
          const gap = 20 * (f.k + other.k) + 6;
          if (d < gap) {
            const push = (100 * (1 - d / gap) ** 2) / d;
            dx += u * push;
            dy += v * push * 1.25;
          }
        }
        const margin = Math.min(26, H * 0.21);
        dx += 4 * (Math.max(0, margin - f.px) - Math.max(0, margin + f.px - w));
        dy += 5 * (Math.max(0, margin - f.py) - Math.max(0, margin + f.py - H));
        const delta = Math.atan2(dy, dx) - f.a;
        const err = Math.atan2(sin(delta), cos(delta));
        const turn = Math.max(-4.2, Math.min(4.2, err * 4.4));
        f.turn += (turn - f.turn) * (1 - Math.exp(-step * 12));
        f.a += f.turn * step;
        const maxSpeed = 47 + (i % 4) * 6 + f.interest * 71;
        const cruise = 9 + Math.min(maxSpeed, Math.hypot(dx, dy) * 1.38) * Math.max(0, cos(err));
        f.speed += (cruise - f.speed) * (1 - Math.exp(-step * (cruise > f.speed ? 4 : 8)));
        f.beat += step * (3.9 + f.speed * 0.092 + i * 0.11);
      }
      for (const f of school) {
        const vx = cos(f.a) * f.speed,
          vy = sin(f.a) * f.speed;
        // Gradually steer into the current near the edge instead of clipping.
        const roomX = vx < 0 ? f.px : w - f.px,
          roomY = vy < 0 ? f.py : H - f.py;
        const room = Math.min(roomX / Math.max(0.01, abs(cos(f.a))), roomY / Math.max(0.01, abs(sin(f.a))));
        const brake = Math.min(1, Math.max(0, (room - 16) / 26));
        f.px += vx * brake * step;
        f.py += vy * brake * step;
      }
    }
    function drawWakes() {
      if (active && !reduced.matches) {
        const last = wakes[wakes.length - 1];
        if (!last || (time - last.t > 0.19 && Math.hypot(mx - last.x, my - last.y) > 50)) {
          if (last || Math.hypot(tx - mx, ty - my) > 3) wakes.push({ x: mx, y: my, t: time });
        }
      }
      while (wakes.length && time - wakes[0].t >= 1.15) wakes.shift();
      for (const wake of wakes) {
        const u = (time - wake.t) / 1.15;
        ctx.globalAlpha = 0.14 * (1 - u) ** 2 * Math.min(1, u * 10);
        ctx.strokeStyle = light ? '#0b9c9f' : '#63e6d4';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.ellipse(wake.x, wake.y, 7 + u * 47, 4 + u * 23, 0, 0, TAU);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    const foam = pts.slice(0, eco ? 10 : 27),
      blossoms = pts.slice(0, eco ? 17 : 39),
      dust = pts.slice(40, eco ? 48 : 61);
    function fish() {
      const teal = light ? '#0b9c9f' : '#63e6d4';
      for (let j = 0; j < 3; j++) {
        ctx.beginPath();
        ctx.strokeStyle = teal + '24';
        ctx.lineWidth = 0.8;
        for (let x = 0; x <= w; x += 4)
          ctx.lineTo(x, H * (0.52 + 0.26 * sin((x / w) * 7 + time * 0.33 + j * 0.29) + 0.03 * j));
        ctx.stroke();
      }
      for (const [a, b, c, d] of foam) {
        const x = a * w + 8 * sin(time * d + 7),
          y = ((((b - time * 0.028 * (1 + c)) % 1) + 1) % 1) * H;
        circle(x, y, 1 + c * 2, teal + '5a');
        circle(x - 0.4, y - 0.5, 0.5 + c, '#ffffffc0');
      }
      drawWakes();
      school.forEach((f, i) => {
        const x = f.px,
          y = f.py,
          depth = f.k;
        const swing = sin(f.beat) * (1.8 + f.speed * 0.022) - f.turn * 0.66;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(f.a);
        ctx.scale(depth, depth);
        const color =
          i === 3 || i === 6 ? (light ? '#ec905b' : '#ffc792') : i % 2 ? (light ? '#1589a4' : '#88cffe') : teal;
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.64;
        ctx.beginPath();
        ctx.moveTo(-8, 0);
        ctx.quadraticCurveTo(-14, swing, -20, -6 + swing);
        ctx.quadraticCurveTo(-17, swing, -20, 6 + swing);
        ctx.closePath();
        ctx.fill();
        for (let s of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(5, 1 * s);
          ctx.quadraticCurveTo(3, s * 7, -5, s * 9);
          ctx.lineTo(-1, 0);
          ctx.fill();
        }
        ctx.globalAlpha = 0.94;
        ctx.beginPath();
        ctx.moveTo(-12, swing * 0.3);
        ctx.bezierCurveTo(-3, -3, 4, -10, 13, -1);
        ctx.quadraticCurveTo(14, 0, 13, 1);
        ctx.bezierCurveTo(4, 10, -3, 3, -12, swing * 0.3);
        ctx.fill();
        ctx.strokeStyle = '#ffffff94';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-5, -0.5);
        ctx.quadraticCurveTo(3, -4, 8, -2);
        ctx.stroke();
        circle(8, -1.4, 1, light ? '#164456' : '#0f494d');
        ctx.restore();
      });
    }
    function petals() {
      const color = light ? '#d86590' : '#ff9dbd';
      glow(w * 0.55, H * 0.5, H * 0.9, color + '19');
      for (const [a, b, c, d] of blossoms) {
        const x = (a * w + time * (8 + c * 7) + 12 * sin(time + d * 10) + w) % w;
        const y = ((b + time * (0.037 + d * 0.067)) % 1) * (H + 40) - 20;
        const near = power * Math.exp(-((Math.hypot(mx - x, my - y) / 106) ** 2));
        const size = 3 + 6 * c;
        ctx.save();
        ctx.translate(x + near * wind * 34, y - near * (10 + wind * wind * 16));
        ctx.rotate(d * TAU + time * (c - 0.5) * 1.4 + wind * near * 1.5);
        ctx.scale(size * (0.34 + Math.sqrt(0.025 + cos(time * 0.65 + d * 13) ** 2) * 0.65), size);
        ctx.globalAlpha = 0.44 + c * 0.5;
        const g = ctx.createLinearGradient(0, -1, 0, 1);
        g.addColorStop(0, light ? '#ed7ca9' : '#ff8bb7');
        g.addColorStop(1, light ? '#ffdbd8' : '#ffe0df');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, 1);
        ctx.bezierCurveTo(-1.4, 0.1, -0.63, -1.35, -0.21, -0.96);
        ctx.lineTo(0, -0.66);
        ctx.lineTo(0.26, -1);
        ctx.bezierCurveTo(0.77, -1.19, 1.13, 0.3, 0, 1);
        ctx.fill();
        ctx.restore();
      }
      for (const [a, b, c, d] of dust)
        circle(w * a, b * H + 5 * cos(time + d * 6), 1.6 * c + 0.5, light ? '#f6ba6b9e' : '#fed997bc');
    }
    function stopped() {
      return document.hidden || !visible || reduced.matches;
    }
    const draw = style === 'fish' ? fish : petals;
    function paint(now) {
      request = 0;
      dt = stamp ? Math.max(0, Math.min(0.05, (now - stamp) / 1000)) : 0;
      stamp = now;
      const steps = Math.max(1, Math.ceil(dt * 120)),
        step = dt / steps;
      for (let n = 0; n < steps; n++) {
        time += step;
        const k = -Math.expm1(-step * 14);
        mx += (tx - mx) * k;
        my += (ty - my) * k;
        power += ((active ? 1 : 0) - power) * -Math.expm1(-step * (active ? 6 : 3.6));
        wind += ((active ? Math.tanh((tx - mx) / 55) : 0) - wind) * -Math.expm1(-step * 5);
        if (style === 'fish') swim(step);
      }
      light = h.dataset.theme === 'light';
      ctx.clearRect(0, 0, w, H);
      draw();
      if (!stopped()) request = requestAnimationFrame(paint);
    }

    function resume() {
      cancelAnimationFrame(request);
      request = stamp = 0;
      if (document.hidden || !visible || !field.isConnected) return;
      const r = field.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (w !== r.width || H !== r.height) {
        for (const f of school) {
          if (w && H) {
            f.px *= r.width / w;
            f.py *= r.height / H;
          }
        }
        w = r.width;
        H = r.height;
        wakes.length = 0;
      }
      const dpr = Math.min(devicePixelRatio || 1, eco ? 1 : 2);
      if (art.width !== Math.round(w * dpr) || art.height !== Math.round(H * dpr)) {
        art.width = Math.round(w * dpr);
        art.height = Math.round(H * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint(performance.now());
    }
    function releasePointer() {
      active = false;
    }
    const view = field.closest('#view');
    on(view, 'pointermove', (e) => {
      if (stopped() || e.pointerType === 'touch') return;
      const r = field.getBoundingClientRect(),
        x = e.clientX - r.left,
        y = e.clientY - r.top;
      if (x < 0 || y < 0 || x > w || y > H) {
        releasePointer();
        return;
      }
      if (!active && power < 0.015) {
        mx = x;
        my = y;
      }
      active = true;
      tx = x;
      ty = y;
    });
    on(view, 'pointerleave', releasePointer);
    on(view, 'pointercancel', releasePointer);
    on(window, 'blur', releasePointer);
    on(view, 'scroll', releasePointer);
    on(document, 'visibilitychange', () => {
      releasePointer();
      resume();
    });
    on(reduced, 'change', () => {
      releasePointer();
      resume();
    });
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && field.isConnected;
      if (!visible) releasePointer();
      resume();
    });
    observer.observe(field);
    const size = new ResizeObserver(resume);
    size.observe(field);
    const theme = new MutationObserver(resume);
    theme.observe(h, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      visible = false;
      cancelAnimationFrame(request);
      observer.disconnect();
      size.disconnect();
      theme.disconnect();
    };
  }
  return { sync, change, clear };
})();
