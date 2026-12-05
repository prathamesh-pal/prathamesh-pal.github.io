/**
 * Fish layer: a few koi-like fish that swim, and now and then leap out of the water.
 *
 * Draws on its own transparent canvas (sits between <Water/> and the page), and talks to the real
 * ripple simulation in Water.tsx through a window event: "water:disturb" { x, y, amp, r } in CSS px.
 *
 * Model: every fish lives on the water plane (x, y) with a height z above it. The screen sees the
 * plane slightly from the side, so a fish at height z is drawn K·z px higher than its shadow. That
 * one idea makes the leap read as a real parabola with the body rotating along it.
 */

const SEG = 14;              // spine segments
const NP = SEG + 3;          // outline points: nose tip, nose cap, then the spine
const K = 0.75;              // screen lift per unit of height
const GD = 720;              // droplet gravity
const TAU = Math.PI * 2;
const SIZES = [1, 0.84, 0.72];
const LIGHT = [-0.55, -0.83]; // light comes from the upper left

type RGB = [number, number, number];

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const angDiff = (a: number, b: number) => {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  return d;
};
const rgba = (c: RGB, a: number) =>
  `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a <= 0 ? 0 : a >= 1 ? 1 : a.toFixed(3)})`;

/** body half-width along the spine, 0..1 (u = 0 nose, 1 tail base): blunt head, full shoulders, slim peduncle */
const prof = (u: number) =>
  u < 0.3
    ? 0.5 + 0.5 * Math.pow(Math.sin((Math.PI / 2) * (u / 0.3)), 0.8)
    : 0.09 + 0.91 * Math.pow(Math.cos((Math.PI / 2) * ((u - 0.3) / 0.7)), 1.1);

interface Palette {
  body: RGB; bodyA: number; finA: number;
  sheen: RGB; sheenA: number;
  patch: RGB; patchA: number;
  rim: RGB; rimA: number;
  eye: RGB; eyeA: number;
  shadow: RGB; shadowA: number;
  drop: RGB; dropA: number; dropHi: RGB; dropHiA: number;
  ring: RGB; ringA: number; ringHi: RGB; ringHiA: number;
}

/** Everything is derived from the portfolio's own tokens, so a theme switch just re-derives it. */
function makePalette(fg: RGB, bg: RGB): Palette {
  const dark = bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114 < 110;
  if (dark) {
    return {
      body: [255, 150, 70], bodyA: 0.62, finA: 0.34,
      sheen: [255, 236, 200], sheenA: 0.2,
      patch: [255, 70, 30], patchA: 0.62,
      rim: [255, 190, 130], rimA: 0.55,
      eye: [30, 14, 8], eyeA: 0.9,
      shadow: [0, 0, 0], shadowA: 0,
      drop: [255, 170, 100], dropA: 0.75, dropHi: [255, 236, 205], dropHiA: 0.95,
      ring: [255, 140, 70], ringA: 0.8, ringHi: [255, 214, 170], ringHiA: 0.6,
    };
  }
  return {
    body: [236, 118, 40], bodyA: 0.74, finA: 0.36,
    sheen: [255, 244, 224], sheenA: 0.3,
    patch: [214, 48, 20], patchA: 0.66,
    rim: [120, 40, 14], rimA: 0.4,
    eye: [30, 14, 8], eyeA: 0.9,
    shadow: fg, shadowA: 0.12,
    drop: [226, 96, 34], dropA: 0.7, dropHi: [255, 244, 224], dropHiA: 0.9,
    ring: [214, 80, 28], ringA: 0.8, ringHi: [255, 226, 190], ringHiA: 0.7,
  };
}

type State = "swim" | "approach" | "air" | "dive";

interface Fish {
  x: number; y: number; z: number; vz: number; g: number;      // head on the water plane, height, gravity
  heading: number; turn: number; speed: number; burst: number; plunge: number;
  flee: number; fleeAng: number;
  len: number; side: -1 | 0 | 1;
  phase: number; finPhase: number; flick: number; wet: number;
  s1: number; s2: number; s3: number;                           // personal wander phases
  state: State; stateT: number; depth: number; nextJump: number;
  jumpDir: number; jumpV: number; jumpT: number; apexZ: number; airT: number;
  visAngle: number; wakeT: number; dripT: number; ringT: number;
  sx: Float64Array; sy: Float64Array;                           // spine, head → tail, screen space
  patches: { u: number; r: number; o: number }[];
}
interface Drop { on: boolean; x: number; y: number; z: number; vx: number; vy: number; vz: number; r: number }
interface Ring { on: boolean; x: number; y: number; r0: number; r1: number; age: number; life: number; a: number }

const disturb = (x: number, y: number, amp: number, r: number) =>
  window.dispatchEvent(new CustomEvent("water:disturb", { detail: { x, y, amp, r } }));

/** Starts the fish layer on `canvas`. Returns a cleanup function. Does nothing under reduced motion. */
export function createFishLayer(canvas: HTMLCanvasElement): () => void {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let stop: (() => void) | null = null;
  const sync = () => {
    if (reduce.matches) { stop?.(); stop = null; }
    else if (!stop) stop = run(canvas);
  };
  sync();
  reduce.addEventListener("change", sync);
  return () => { reduce.removeEventListener("change", sync); stop?.(); stop = null; };
}

function run(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  let W = 0, H = 0, dpr = 1, mobile = false, gl = 0, gr = 0, gutterMode = false, boost = 1;
  let fish: Fish[] = [];
  let drops: Drop[] = [], rings: Ring[] = [];
  let pal = makePalette([235, 231, 223], [157, 178, 255]);
  let raf = 0, last = 0, now = 0, lastLaunch = -99;

  /* ---------- theme ---------- */
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const pctx = probe.getContext("2d", { willReadFrequently: true })!;
  const parse = (v: string, fallback: string): RGB => {
    pctx.clearRect(0, 0, 1, 1);
    pctx.fillStyle = fallback;
    pctx.fillStyle = v || fallback;
    pctx.fillRect(0, 0, 1, 1);
    const d = pctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  };
  const readTheme = () => {
    const s = getComputedStyle(document.documentElement);
    pal = makePalette(
      parse(s.getPropertyValue("--fg").trim(), "#ebe7df"),
      parse(s.getPropertyValue("--accent").trim(), "#9db2ff"),
    );
  };

  /* ---------- space ---------- */
  interface Bounds { x0: number; x1: number; y0: number; y1: number; hx0: number; hx1: number }
  const boundsFor = (f: Fish): Bounds => {
    const mv = f.len * 0.55, my = f.len * 0.45 + 10;
    let x0 = mv, x1 = W - mv, hx0 = 8, hx1 = W - 8;
    if (gutterMode && f.side < 0) { x1 = gl - f.len * 0.1; hx1 = gl + 10; }
    else if (gutterMode && f.side > 0) { x0 = W - gr + f.len * 0.1; hx0 = W - gr - 10; }
    return { x0, x1: Math.max(x1, x0 + 40), y0: my, y1: Math.max(H - my, my + 40), hx0, hx1 };
  };

  const makeFish = (i: number): Fish => {
    return {
      x: 0, y: 0, z: 0, vz: 0, g: 800,
      heading: 0, turn: 0, speed: 0, burst: 0, plunge: 0, flee: 0, fleeAng: 0,
      len: 120, side: 0,
      phase: rnd(0, TAU), finPhase: rnd(0, TAU), flick: 0, wet: 0,
      s1: rnd(0, TAU), s2: rnd(0, TAU), s3: rnd(0, TAU),
      state: "swim", stateT: 0, depth: 0.5,
      nextJump: now + (i === 0 ? rnd(4, 8) : i === 1 ? rnd(11, 18) : rnd(18, 28)),
      jumpDir: 0, jumpV: 0, jumpT: 1, apexZ: 60, airT: 0,
      visAngle: 0, wakeT: rnd(0, 0.3), dripT: 0, ringT: rnd(0.5, 1.5),
      sx: new Float64Array(SEG + 1), sy: new Float64Array(SEG + 1),
      patches: [
        { u: rnd(0.14, 0.24), r: rnd(0.55, 0.8), o: rnd(-0.35, 0.35) },
        { u: rnd(0.4, 0.52), r: rnd(0.6, 0.95), o: rnd(-0.4, 0.4) },
        { u: rnd(0.66, 0.76), r: rnd(0.4, 0.6), o: rnd(-0.3, 0.3) },
      ],
    };
  };

  const place = (f: Fish) => {
    const b = boundsFor(f);
    f.x = rnd(b.x0, b.x1); f.y = rnd(b.y0, b.y1);
    f.heading = Math.atan2((b.y0 + b.y1) / 2 - f.y, (b.x0 + b.x1) / 2 - f.x) + rnd(-0.7, 0.7);
    f.speed = f.len * 0.5;
    const seg = (f.len * 0.78) / SEG;
    for (let i = 0; i <= SEG; i++) {
      f.sx[i] = f.x - Math.cos(f.heading) * seg * i;
      f.sy[i] = f.y - Math.sin(f.heading) * seg * i;
    }
  };

  const layout = () => {
    W = innerWidth; H = innerHeight;
    mobile = W < 720 || matchMedia("(pointer: coarse)").matches;
    dpr = Math.min(devicePixelRatio || 1, mobile ? 1.25 : 1.5);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const r = document.querySelector(".page")?.getBoundingClientRect();
    gl = r ? Math.max(0, r.left) : 0;
    gr = r ? Math.max(0, W - r.right) : 0;
    gutterMode = Math.min(gl, gr) >= 230;         // wide screens: fish live in the side water
    boost = gutterMode ? 1 : 1.5;                  // narrow screens: they swim under the column, so lift them a little

    const count = mobile ? 2 : 3;
    const dropCap = mobile ? 56 : 140, ringCap = mobile ? 18 : 36;
    if (drops.length !== dropCap) drops = Array.from({ length: dropCap }, () => ({ on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 1 }));
    if (rings.length !== ringCap) rings = Array.from({ length: ringCap }, () => ({ on: false, x: 0, y: 0, r0: 0, r1: 0, age: 0, life: 1, a: 0 }));

    const base = clamp(W * 0.095, 92, 158);
    const fresh = fish.length !== count;
    if (fresh) fish = Array.from({ length: count }, (_, i) => makeFish(i));
    const third = Math.random() < 0.5 ? -1 : 1;
    fish.forEach((f, i) => {
      f.len = base * SIZES[i];
      f.side = gutterMode ? (i === 0 ? -1 : i === 1 ? 1 : (third as -1 | 1)) : 0;
      if (fresh) place(f);
    });
  };

  /* ---------- particles ---------- */
  const spawnRing = (x: number, y: number, r0: number, r1: number, life: number, a: number, delay = 0) => {
    for (const r of rings) if (!r.on) {
      r.on = true; r.x = x; r.y = y; r.r0 = r0; r.r1 = r1; r.age = -delay; r.life = life; r.a = a;
      return;
    }
  };
  const spawnDrop = (x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number) => {
    for (const d of drops) if (!d.on) {
      d.on = true; d.x = x; d.y = y; d.z = z; d.vx = vx; d.vy = vy; d.vz = vz; d.r = r;
      return;
    }
  };

  /** power 1 = a fish coming back in, ~0.6 = a fish leaving; scale follows fish size */
  const splash = (x: number, y: number, scale: number, power: number) => {
    spawnRing(x, y, 4 * scale, 56 * scale, 1.85, 0.66 * power);
    spawnRing(x, y, 3 * scale, 88 * scale, 2.25, 0.48 * power, 0.12);
    if (power > 0.8) spawnRing(x, y, 2 * scale, 120 * scale, 2.7, 0.34, 0.26);
    const n = Math.round((mobile ? 9 : 16) * power);
    for (let i = 0; i < n; i++) {
      const a = rnd(0, TAU), sp = rnd(22, 96) * scale * (0.62 + 0.66 * power);
      spawnDrop(x + Math.cos(a) * 3, y + Math.sin(a) * 2, 1, Math.cos(a) * sp, Math.sin(a) * sp * 0.6,
        rnd(120, 300) * scale * power, rnd(0.9, 2.1) * Math.sqrt(scale));
    }
    for (let i = 0; i < 2; i++) {
      const a = rnd(0, TAU);
      spawnDrop(x, y, 2, Math.cos(a) * 24 * scale, Math.sin(a) * 14 * scale, rnd(260, 360) * scale * power, rnd(2.2, 3) * Math.sqrt(scale));
    }
    disturb(x, y, power > 0.8 ? 55 : 36, power > 0.8 ? 3.6 : 3);
  };

  const stepParticles = (dt: number) => {
    for (const r of rings) if (r.on) { r.age += dt; if (r.age >= r.life) r.on = false; }
    for (const d of drops) {
      if (!d.on) continue;
      d.vz -= GD * dt; d.z += d.vz * dt; d.x += d.vx * dt; d.y += d.vy * dt;
      if (d.z <= 0 && d.vz < 0) {
        d.on = false;
        if (Math.random() < 0.7) spawnRing(d.x, d.y, 0.8, 6 + d.r * 5, 0.8, 0.32);
        if (d.r > 1.2 && Math.random() < 0.35) disturb(d.x, d.y, 7, 1.6);
      }
    }
  };

  /* ---------- jumping ---------- */
  const planJump = (f: Fish): boolean => {
    const b = boundsFor(f);
    let T = rnd(0.96, 1.24), V = f.len * rnd(0.98, 1.34);
    const apexZ = f.len * rnd(0.54, 0.76);
    const need = (t: number, v: number) => v * t + 0.68 * f.len;   // flight distance plus run-up
    const roomR = b.hx1 - f.x, roomL = f.x - b.hx0;
    const facingRight = Math.cos(f.heading) >= 0;
    let n = need(T, V);
    let okR = roomR >= n, okL = roomL >= n;
    if (!okR && !okL) {
      T = 0.92; V = f.len * 0.9; n = need(T, V);
      okR = roomR >= n; okL = roomL >= n;
      if (!okR && !okL) return false;
    }
    const right = okR && okL ? facingRight : okR;
    f.jumpDir = (right ? 0 : Math.PI) + rnd(-0.16, 0.16);
    f.jumpV = V; f.jumpT = T; f.apexZ = apexZ; f.g = (8 * apexZ) / (T * T);
    f.state = "approach"; f.stateT = 0;
    return true;
  };

  const launch = (f: Fish) => {
    f.state = "air"; f.stateT = 0; f.airT = 0;
    f.z = 0.01; f.vz = (f.g * f.jumpT) / 2;
    f.speed = f.jumpV; f.turn = 0; f.heading = f.jumpDir;
    f.visAngle = f.heading; f.flick = 1; f.wet = 1; f.dripT = 0.05;
    lastLaunch = now;
    splash(f.x, f.y, f.len / 140, 0.6);
  };

  const land = (f: Fish) => {
    const impact = Math.abs(f.vz);
    f.z = 0; f.vz = 0;
    f.state = "dive"; f.stateT = 0;
    f.plunge = K * impact * 0.68;                 // keeps the downward motion, so the dive curves out smoothly
    f.flick = 0.7;
    f.nextJump = now + rnd(10, 22);
    lastLaunch = now;
    splash(f.x, f.y, f.len / 140, 1);
  };

  /* ---------- per-fish update ---------- */
  const step = (f: Fish, dt: number) => {
    f.stateT += dt;
    const air = f.state === "air";
    const b = boundsFor(f);

    if (!air) {
      let target = (Math.sin(now * 0.37 + f.s1) * 0.6 + Math.sin(now * 0.93 + f.s2) * 0.4) * 0.75;
      let maxTurn = 1.05;
      if (f.state === "approach") { target = clamp(angDiff(f.heading, f.jumpDir) * 3, -2.4, 2.4); maxTurn = 2.2; }
      if (f.flee > 0) { f.flee -= dt; target = clamp(angDiff(f.heading, f.fleeAng) * 4, -3, 3); maxTurn = 3; }
      if (f.state !== "approach") {
        const la = f.len + f.speed * 0.7;
        const ax = f.x + Math.cos(f.heading) * la, ay = f.y + Math.sin(f.heading) * la;
        const out = Math.max(b.x0 - ax, ax - b.x1, b.y0 - ay, ay - b.y1, 0);
        if (out > 0) {
          const want = Math.atan2((b.y0 + b.y1) / 2 - f.y, (b.x0 + b.x1) / 2 - f.x);
          const w = clamp(out / (f.len * 0.5), 0, 1);
          target += (clamp(angDiff(f.heading, want) * 2.4, -2.4, 2.4) - target) * w;
          maxTurn = Math.max(maxTurn, 1 + w);
        }
      }
      f.turn += (target - f.turn) * Math.min(1, dt * 3);
      f.turn = clamp(f.turn, -maxTurn, maxTurn);
      f.heading += f.turn * dt;

      const base = f.len * (0.47 + 0.18 * Math.sin(now * 0.21 + f.s3));
      let vt = base * (1 - (0.3 * Math.abs(f.turn)) / 1.2) + f.burst;
      if (f.state === "approach") vt = f.jumpV;
      else if (f.state === "dive") vt = Math.max(vt, f.jumpV * 0.6 * Math.exp(-f.stateT * 1.2));
      f.speed += (vt - f.speed) * Math.min(1, dt * (f.state === "approach" ? 2.4 : 1.2));
    }
    f.burst *= Math.exp(-dt * 1.5);

    f.x += Math.cos(f.heading) * f.speed * dt;
    f.y += Math.sin(f.heading) * f.speed * dt + f.plunge * dt;
    f.plunge *= Math.exp(-dt * 3.5);
    f.x = clamp(f.x, 4, W - 4); f.y = clamp(f.y, 4, H - 4);

    const dTarget = f.state === "approach" || air ? 0 : 0.5 + 0.12 * Math.sin(now * 0.3 + f.s1);
    f.depth += (dTarget - f.depth) * Math.min(1, dt * (f.state === "approach" ? 2 : 1.1));

    /* state machine */
    if (f.state === "swim") {
      if (now >= f.nextJump) {
        if (now - lastLaunch > 4.5 && planJump(f)) { /* approaching */ }
        else f.nextJump = now + 1.2;
      }
    } else if (f.state === "approach") {
      if (Math.abs(angDiff(f.heading, f.jumpDir)) < 0.22 && f.depth < 0.12 && f.speed > f.jumpV * 0.8) launch(f);
      else if (f.stateT > 5.2) { f.state = "swim"; f.stateT = 0; f.nextJump = now + rnd(4, 8); }
    } else if (f.state === "dive") {
      if (f.stateT > 1.4) { f.state = "swim"; f.stateT = 0; }
    }

    if (f.state === "air") {
      f.vz -= f.g * dt; f.z += f.vz * dt; f.airT += dt;
      f.dripT -= dt;
      if (f.dripT <= 0) {
        f.dripT = rnd(0.03, 0.07);
        const i = 3 + Math.floor(Math.random() * (SEG - 2));
        spawnDrop(f.sx[i], f.sy[i] + K * f.z, f.z, rnd(-14, 14), rnd(-8, 8), rnd(-20, 40), rnd(0.9, 1.7));
      }
      if (f.z <= 0 && f.vz < 0) land(f);
    }

    /* life of the body */
    const sp = clamp(f.speed / (f.len * 0.7), 0, 1.4);
    const nowAir = f.state === "air";
    f.flick *= Math.exp(-dt * 2.2);
    f.wet = nowAir ? 1 : f.wet * Math.exp(-dt * 0.9);
    f.phase += dt * TAU * (0.95 + 1.5 * sp + (nowAir ? 1.8 : 0) + 1.2 * f.flick);
    f.finPhase += dt * TAU * (0.8 + 0.7 * sp + (nowAir ? 2 : 0));

    /* quiet wake: the surface feels a fish that swims near it */
    if (!nowAir) {
      f.wakeT -= dt;
      if (f.wakeT <= 0) {
        f.wakeT = rnd(0.18, 0.3);
        if (f.depth < 0.75) disturb(f.x, f.y, clamp(1.2 + (0.7 - f.depth) * 4 + sp * 1.5, 0, 6), 1.7);
      }
      f.ringT -= dt;
      if (f.ringT <= 0) {
        f.ringT = rnd(1.1, 2);
        if (f.depth < 0.3) spawnRing(f.x, f.y, 2, 24 * (f.len / 140), 1.3, 0.2);
      }
    }

    /* spine */
    const hx = f.x, hy = f.y - K * f.z, seg = (f.len * 0.78) / SEG;
    if (nowAir) {
      const p = clamp(f.airT / f.jumpT, 0, 1);
      const svx = Math.cos(f.heading) * f.jumpV, svy = Math.sin(f.heading) * f.jumpV - K * f.vz;
      f.visAngle += angDiff(f.visAngle, Math.atan2(svy, svx)) * Math.min(1, dt * 16);
      const back = f.visAngle + Math.PI;
      const sign = Math.cos(f.visAngle) >= 0 ? -1 : 1;            // curl the tail toward the water
      const bend = 0.72 * Math.sin(Math.PI * p) + 0.42 * f.flick;
      f.sx[0] = hx; f.sy[0] = hy;
      for (let i = 1; i <= SEG; i++) {
        const a = back + sign * bend * (i / SEG);
        f.sx[i] = f.sx[i - 1] + Math.cos(a) * seg;
        f.sy[i] = f.sy[i - 1] + Math.sin(a) * seg;
      }
    } else {
      f.sx[0] = hx; f.sy[0] = hy;
      for (let i = 1; i <= SEG; i++) {
        let dx = f.sx[i] - f.sx[i - 1], dy = f.sy[i] - f.sy[i - 1];
        let d = Math.hypot(dx, dy) || 1e-6; dx /= d; dy /= d;
        if (i >= 2) {                                              // a little stiffness keeps the body fluid, not floppy
          let cx = f.sx[i - 1] - f.sx[i - 2], cy = f.sy[i - 1] - f.sy[i - 2];
          const cd = Math.hypot(cx, cy) || 1e-6; cx /= cd; cy /= cd;
          dx = dx * 0.8 + cx * 0.2; dy = dy * 0.8 + cy * 0.2;
          d = Math.hypot(dx, dy) || 1e-6; dx /= d; dy /= d;
        }
        f.sx[i] = f.sx[i - 1] + dx * seg; f.sy[i] = f.sy[i - 1] + dy * seg;
      }
    }
  };

  /* ---------- drawing ---------- */
  const X = new Float64Array(NP), Y = new Float64Array(NP), NX = new Float64Array(NP), NY = new Float64Array(NP), WD = new Float64Array(NP);
  const LX = new Float64Array(NP), LY = new Float64Array(NP), RX = new Float64Array(NP), RY = new Float64Array(NP);
  const qx = new Float64Array(SEG + 1), qy = new Float64Array(SEG + 1);
  let tailB = [0, 0], tailD = [1, 0], tailW = 1, tailL = 1;
  const J = 2;                                                   // outline index of spine point 0

  const trace = (c: CanvasRenderingContext2D, ox: number, oy: number) => {
    c.moveTo(LX[0] + ox, LY[0] + oy);
    for (let k = 1; k < NP - 1; k++) c.quadraticCurveTo(LX[k] + ox, LY[k] + oy, (LX[k] + LX[k + 1]) / 2 + ox, (LY[k] + LY[k + 1]) / 2 + oy);
    c.lineTo(LX[NP - 1] + ox, LY[NP - 1] + oy);
    c.lineTo(RX[NP - 1] + ox, RY[NP - 1] + oy);
    for (let k = NP - 2; k >= 1; k--) c.quadraticCurveTo(RX[k] + ox, RY[k] + oy, (RX[k] + RX[k - 1]) / 2 + ox, (RY[k] + RY[k - 1]) / 2 + oy);
    c.lineTo(RX[0] + ox, RY[0] + oy);
    c.closePath();
  };

  const rot = (v: number[], a: number): [number, number] => {
    const c = Math.cos(a), s = Math.sin(a);
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
  };

  /**
   * Forked caudal fin in its own frame (s along the body, t across it). `sw` bends it into a soft S as it
   * beats; `grow` > 1 draws the longer, fainter veil trailing behind it.
   */
  const tailPath = (c: CanvasRenderingContext2D, sw: number, grow: number, ox: number, oy: number) => {
    const Lt = tailL * grow, d = tailD, n = [-d[1], d[0]];
    const bx = tailB[0] + ox, by = tailB[1] + oy, w0 = tailW, bend = sw * 0.55 * Lt;
    const P = (s: number, t: number): [number, number] => {
      const l = t + bend * (s / Lt) * (s / Lt);
      return [bx + d[0] * s + n[0] * l, by + d[1] * s + n[1] * l];
    };
    let p = P(0, w0);
    c.moveTo(p[0], p[1]);
    const c1 = P(0.35 * Lt, 0.28 * Lt), c2 = P(0.78 * Lt, 0.5 * Lt), tu = P(Lt, 0.42 * Lt);
    c.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], tu[0], tu[1]);
    const cu = P(0.86 * Lt, 0.15 * Lt), nt = P(0.62 * Lt, 0);
    c.quadraticCurveTo(cu[0], cu[1], nt[0], nt[1]);
    const cl = P(0.86 * Lt, -0.15 * Lt), tl = P(Lt, -0.42 * Lt);
    c.quadraticCurveTo(cl[0], cl[1], tl[0], tl[1]);
    const c3 = P(0.78 * Lt, -0.5 * Lt), c4 = P(0.35 * Lt, -0.28 * Lt);
    p = P(0, -w0);
    c.bezierCurveTo(c3[0], c3[1], c4[0], c4[1], p[0], p[1]);
    c.closePath();
  };

  /** a broad, swept-back fin: full along the leading edge, tapering to a soft tip */
  const finPath = (c: CanvasRenderingContext2D, rx: number, ry: number, dx: number, dy: number, len: number, wid: number, side: number) => {
    const px = -dy * side, py = dx * side;
    c.moveTo(rx, ry);
    c.bezierCurveTo(rx + dx * len * 0.3 + px * wid * 1.1, ry + dy * len * 0.3 + py * wid * 1.1,
      rx + dx * len * 0.8 + px * wid * 0.9, ry + dy * len * 0.8 + py * wid * 0.9, rx + dx * len, ry + dy * len);
    c.quadraticCurveTo(rx + dx * len * 0.55 - px * wid * 0.25, ry + dy * len * 0.55 - py * wid * 0.25, rx, ry);
    c.closePath();
  };

  const drawFish = (c: CanvasRenderingContext2D, f: Fish) => {
    const L = f.len, wmax = L * 0.112;
    const air = f.state === "air";
    const sp = clamp(f.speed / (L * 0.7), 0, 1.4);
    const amp = L * (0.03 + 0.038 * sp) * (1 + 0.95 * f.flick);
    const A = (1 - 0.42 * f.depth) * boost;
    const zr = air ? clamp(f.z / f.apexZ, 0, 1) : 0;

    /* swim wave on top of the spine: small at the head, full at the tail */
    for (let j = 0; j <= SEG; j++) {
      const a = Math.max(0, j - 1), b = Math.min(SEG, j + 1);
      let tx = f.sx[b] - f.sx[a], ty = f.sy[b] - f.sy[a];
      const d = Math.hypot(tx, ty) || 1e-6; tx /= d; ty /= d;
      const u = j / SEG;
      const off = amp * Math.sin(TAU * u * 0.85 - f.phase) * (0.1 + 0.9 * u * u);
      qx[j] = f.sx[j] - ty * off; qy[j] = f.sy[j] + tx * off;
    }
    for (let j = 0; j <= SEG; j++) { X[j + J] = qx[j]; Y[j + J] = qy[j]; WD[j + J] = wmax * prof(j / SEG); }
    {                                                            // a rounded snout: a cap, then the tip
      let tx = qx[0] - qx[1], ty = qy[0] - qy[1];
      const d = Math.hypot(tx, ty) || 1e-6; tx /= d; ty /= d;
      X[1] = qx[0] + tx * L * 0.022; Y[1] = qy[0] + ty * L * 0.022; WD[1] = WD[J] * 0.78;
      X[0] = qx[0] + tx * L * 0.05; Y[0] = qy[0] + ty * L * 0.05; WD[0] = 0;
    }
    for (let k = 0; k < NP; k++) {
      const a = Math.max(0, k - 1), b = Math.min(NP - 1, k + 1);
      let tx = X[b] - X[a], ty = Y[b] - Y[a];
      const d = Math.hypot(tx, ty) || 1e-6; tx /= d; ty /= d;
      NX[k] = -ty; NY[k] = tx;
      LX[k] = X[k] + NX[k] * WD[k]; LY[k] = Y[k] + NY[k] * WD[k];
      RX[k] = X[k] - NX[k] * WD[k]; RY[k] = Y[k] - NY[k] * WD[k];
    }

    /* tail geometry */
    {
      const e = NP - 1;
      let tx = X[e] - X[e - 1], ty = Y[e] - Y[e - 1];
      const d = Math.hypot(tx, ty) || 1e-6; tx /= d; ty /= d;
      tailB = [X[e], Y[e]]; tailD = [tx, ty]; tailW = Math.max(WD[e], L * 0.018); tailL = L * 0.26;
    }
    const swing = Math.sin(f.phase - TAU * 0.85 - 0.9) * (0.34 + 0.3 * sp + 0.62 * f.flick);

    /* shadow on the water plane / the bed */
    if (pal.shadowA > 0) {
      const ox = 3 + 0.25 * f.z + f.depth * 8, oy = 5 + K * f.z + f.depth * 10;
      const a = pal.shadowA * A * (1 - 0.35 * zr);
      c.save();
      c.fillStyle = rgba(pal.shadow, a);
      c.strokeStyle = rgba(pal.shadow, a * 0.35);
      c.lineWidth = 5; c.lineJoin = "round";
      c.beginPath(); trace(c, ox, oy); c.fill(); c.stroke();
      c.fillStyle = rgba(pal.shadow, a * 0.7);
      c.beginPath(); tailPath(c, swing, 1, ox, oy); c.fill();
      c.restore();
    }

    c.save();
    if (air) {                                                   // nearer the viewer at the top of the leap
      const sc = 1 + 0.13 * zr;
      c.translate(f.sx[0], f.sy[0]); c.scale(sc, sc); c.translate(-f.sx[0], -f.sy[0]);
    }

    /* tail: a faint veil, then the fin itself, clearer at the root and fading to the tips */
    const reach = tailL * 1.25;
    const tg = c.createLinearGradient(tailB[0], tailB[1], tailB[0] + tailD[0] * reach, tailB[1] + tailD[1] * reach);
    tg.addColorStop(0, rgba(pal.body, pal.finA * 1.7 * A));
    tg.addColorStop(1, rgba(pal.body, pal.finA * 0.45 * A));
    c.fillStyle = rgba(pal.body, pal.finA * 0.4 * A);
    c.beginPath(); tailPath(c, swing * 1.3, 1.22, 0, 0); c.fill();
    c.fillStyle = tg;
    c.beginPath(); tailPath(c, swing, 1, 0, 0); c.fill();

    /* pectoral and pelvic fins: swept back, fluttering at cruise, spread wide in the air */
    const fins: [number, number, number, number][] = [[0.26, 0.2, 0.062, 0.7], [0.58, 0.12, 0.04, 0.75]];
    for (const [u, flen, fwid, spread] of fins) {
      const k = Math.round(u * SEG) + J;
      const a = Math.max(0, k - 1), b = Math.min(NP - 1, k + 1);
      let tx = X[b] - X[a], ty = Y[b] - Y[a];
      const d = Math.hypot(tx, ty) || 1e-6; tx /= d; ty /= d;
      for (const side of [1, -1]) {
        const ang = side * (spread + 0.16 * Math.sin(f.finPhase + side * 0.8 + u * 5) + (air ? 0.5 : 0));
        const dir = rot([tx, ty], ang);
        const rx = X[k] + NX[k] * WD[k] * 0.78 * side, ry = Y[k] + NY[k] * WD[k] * 0.78 * side;
        const fg = c.createLinearGradient(rx, ry, rx + dir[0] * L * flen, ry + dir[1] * L * flen);
        fg.addColorStop(0, rgba(pal.body, pal.finA * 1.5 * A));
        fg.addColorStop(1, rgba(pal.body, pal.finA * 0.5 * A));
        c.fillStyle = fg;
        c.beginPath();
        finPath(c, rx, ry, dir[0], dir[1], L * flen, L * fwid, side);
        c.fill();

        // Fine translucent fin ray: gives the membrane a little structure without visual noise.
        c.strokeStyle = rgba(pal.sheen, pal.sheenA * 0.42 * A);
        c.lineWidth = Math.max(0.45, L * 0.0022);
        c.beginPath();
        c.moveTo(rx + dir[0] * L * flen * 0.12, ry + dir[1] * L * flen * 0.12);
        c.quadraticCurveTo(
          rx + dir[0] * L * flen * 0.48 - NX[k] * L * fwid * 0.12,
          ry + dir[1] * L * flen * 0.48 - NY[k] * L * fwid * 0.12,
          rx + dir[0] * L * flen * 0.82,
          ry + dir[1] * L * flen * 0.82,
        );
        c.stroke();
      }
    }

    /* body: base, markings, light — clipped to the outline */
    c.fillStyle = rgba(pal.body, pal.bodyA * A);
    c.beginPath(); trace(c, 0, 0); c.fill();

    c.save();
    c.beginPath(); trace(c, 0, 0); c.clip();
    c.fillStyle = rgba(pal.patch, pal.patchA * A);
    for (const p of f.patches) {
      const k = clamp(Math.round(p.u * SEG), 1, SEG - 1) + J;
      const ang = Math.atan2(-NX[k], NY[k]);                   // tangent angle, from the normal
      c.beginPath();
      c.ellipse(X[k] + NX[k] * WD[k] * p.o, Y[k] + NY[k] * WD[k] * p.o, p.r * wmax * 1.9, p.r * wmax * 1.05, ang, 0, TAU);
      c.fill();
    }
    c.lineCap = "round"; c.lineJoin = "round";
    const lit = (k: number) => clamp((NX[k] * LIGHT[0] + NY[k] * LIGHT[1]) * 1.6, -1, 1);
    const gloss = 1 + 2.25 * f.wet;
    /* volume: a soft shade on the side away from the light, a soft glow on the near side */
    c.strokeStyle = rgba(pal.rim, pal.rimA * 0.45 * A);
    c.lineWidth = wmax * 0.9;
    c.beginPath();
    for (let k = J; k < NP; k++) {
      const s = -0.62 * WD[k] * lit(k);
      if (k === J) c.moveTo(X[k] + NX[k] * s, Y[k] + NY[k] * s); else c.lineTo(X[k] + NX[k] * s, Y[k] + NY[k] * s);
    }
    c.stroke();
    c.strokeStyle = rgba(pal.sheen, pal.sheenA * gloss * A);
    c.lineWidth = wmax * 0.75;
    c.beginPath();
    for (let k = J; k < NP - 1; k++) {
      const s = 0.45 * WD[k] * lit(k);
      if (k === J) c.moveTo(X[k] + NX[k] * s, Y[k] + NY[k] * s); else c.lineTo(X[k] + NX[k] * s, Y[k] + NY[k] * s);
    }
    c.stroke();
    /* the one crisp highlight: a thin line along the shoulder, brighter when the fish is wet */
    c.strokeStyle = rgba(pal.sheen, pal.sheenA * 1.2 * gloss * A);
    c.lineWidth = Math.max(0.7, wmax * 0.09);
    c.beginPath();
    for (let k = J + 1; k < NP - 4; k++) {
      const s = 0.72 * WD[k] * lit(k);
      if (k === J + 1) c.moveTo(X[k] + NX[k] * s, Y[k] + NY[k] * s); else c.lineTo(X[k] + NX[k] * s, Y[k] + NY[k] * s);
    }
    c.stroke();
    c.restore();

    /* edge */
    c.strokeStyle = rgba(pal.rim, pal.rimA * A);
    c.lineWidth = 0.8;
    c.beginPath(); trace(c, 0, 0); c.stroke();

    /* eyes */
    c.fillStyle = rgba(pal.eye, pal.eyeA * 0.85 * A);
    const ke = J + 2;
    for (const side of [1, -1]) {
      c.beginPath();
      const ex = X[ke] + NX[ke] * WD[ke] * 0.6 * side;
      const ey = Y[ke] + NY[ke] * WD[ke] * 0.6 * side;
      const er = Math.max(0.9, wmax * 0.085);
      c.arc(ex, ey, er, 0, TAU);
      c.fill();
      c.fillStyle = rgba(pal.sheen, pal.sheenA * 1.7 * A);
      c.beginPath();
      c.arc(ex - er * 0.28, ey - er * 0.3, Math.max(0.35, er * 0.28), 0, TAU);
      c.fill();
      c.fillStyle = rgba(pal.eye, pal.eyeA * 0.85 * A);
    }
    c.restore();
  };

  const drawRings = (c: CanvasRenderingContext2D) => {
    for (const r of rings) {
      if (!r.on || r.age < 0) continue;
      const p = r.age / r.life;
      const rad = r.r0 + (r.r1 - r.r0) * (1 - Math.pow(1 - p, 3));
      const al = r.a * (1 - p) * (1 - p) * Math.min(1, p / 0.06);
      c.lineWidth = 1.3 * (1 - p * 0.5) + 0.2;
      c.strokeStyle = rgba(pal.ring, pal.ringA * al);
      c.beginPath(); c.arc(r.x, r.y, rad, 0, TAU); c.stroke();
      c.lineWidth = 0.8;
      c.strokeStyle = rgba(pal.ringHi, pal.ringHiA * al);
      c.beginPath(); c.arc(r.x, r.y, rad * 0.93, 0, TAU); c.stroke();
    }
  };

  const drawDrops = (c: CanvasRenderingContext2D) => {
    c.fillStyle = rgba(pal.drop, pal.dropA);
    c.beginPath();
    for (const d of drops) if (d.on) { const y = d.y - K * d.z; c.moveTo(d.x + d.r, y); c.arc(d.x, y, d.r, 0, TAU); }
    c.fill();
    c.fillStyle = rgba(pal.dropHi, pal.dropHiA);
    c.beginPath();
    for (const d of drops) if (d.on && d.r > 1.2) {
      const x = d.x - d.r * 0.3, y = d.y - K * d.z - d.r * 0.3, r = d.r * 0.35;
      c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU);
    }
    c.fill();
  };

  const draw = () => {
    ctx.clearRect(0, 0, W, H);
    drawRings(ctx);
    const order = fish.slice().sort((a, b) => a.z - b.z);       // leaping fish on top
    for (const f of order) drawFish(ctx, f);
    drawDrops(ctx);
  };

  /* ---------- loop + events ---------- */
  const frame = (ts: number) => {
    raf = requestAnimationFrame(frame);
    if (last === 0) { last = ts; return; }
    const ms = ts - last;
    if (ms < 14) return;                                         // ~60fps cap on high-refresh screens
    last = ts;
    const dt = Math.min(ms / 1000, 0.05);                        // a hidden tab never turns into a time jump
    now += dt;
    for (const f of fish) step(f, dt);
    stepParticles(dt);
    draw();
  };

  /* a click startles nearby fish; the water itself already ripples from Water.tsx */
  const onDown = (e: PointerEvent) => {
    for (const f of fish) {
      if (f.state === "air") continue;
      const d = Math.hypot(f.x - e.clientX, f.y - e.clientY);
      if (d > 260) continue;
      f.flee = 1.1;
      f.fleeAng = Math.atan2(f.y - e.clientY, f.x - e.clientX) + rnd(-0.3, 0.3);
      f.burst = Math.max(f.burst, f.len * 0.8 * (1 - d / 300));
      f.flick = Math.max(f.flick, 0.8);
      if (f.state === "approach") { f.state = "swim"; f.stateT = 0; f.nextJump = now + rnd(6, 10); }
    }
  };

  readTheme(); layout();
  raf = requestAnimationFrame(frame);
  const mo = new MutationObserver(readTheme);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", layout);
  addEventListener("pointerdown", onDown, { passive: true });

  return () => {
    cancelAnimationFrame(raf); mo.disconnect();
    removeEventListener("resize", layout);
    removeEventListener("pointerdown", onDown);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
}