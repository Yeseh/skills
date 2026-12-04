/* Cinematic Deck scenes — optional three.js layers whose look comes from the theme.
 * Load after deck.js (and diagram.js). three.js is imported lazily, only when the theme asks for
 * a backdrop scene or the deck contains a [data-scene] element; a deck without either pays nothing.
 *
 * Theme tokens (theme.css, all optional):
 *   --scene           backdrop preset: none (default) | nebula | lattice | facets
 *   --scene-material  look of in-slide scenes: glow | wire | solid (default: glow on dark, solid on light)
 *   --scene-opacity   backdrop canvas opacity, 0–1 (default 1)
 *   --scene-density   amount of backdrop geometry, 0–2 (default 1)
 *   --scene-color --scene-color-2 --scene-ink --scene-line --scene-bg
 *                     colours (default --accent, --accent-2, --fg, --muted, --bg). Sampled live, so
 *                     they follow --hue and theme switches. --motion scales every movement.
 *
 * In-slide scene:
 *   <div data-scene="globe" aria-label="Three regions, replicated" style="height: 820px">
 *     <b data-at="53.3,-6.3" data-label="eu-west" data-step="1"></b>
 *     <b data-arc="eu-west>us-east" data-flow data-step="2"></b>
 *   </div>
 *   Kinds: globe (data-at + data-arc) · layers (data-layer, data-detail) · bars (data-bar, data-value).
 *   Items are ordinary elements, so data-step / .current / data-class="down: …" drive them.
 *
 * Script API: deck.scene.define(name, ctx => ({ update(frame) {}, dispose() {} }))
 *             deck.scene.backdrop(name, ctx => ({ update(frame) {} }))  ·  deck.scene.ready (Promise)
 * Override the three.js URL with <script src="deck/scene.js" data-three="…/three.module.min.js">. */
(() => {
  'use strict';
  const deck = window.deck;
  if (!deck) { console.warn('[deck] scene.js must load after deck.js'); return; }

  const doc = document, root = doc.documentElement;
  const $$ = (s, r = doc) => Array.from(r.querySelectorAll(s));
  const reduced = deck.reduced;
  const THREE_URL = doc.currentScript?.dataset.three
    || 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.min.js';
  const MAX_LIVE = 6; // in-slide WebGL contexts kept alive; older ones are released and rebuilt on demand

  const kinds = {};
  const presets = {};
  let THREE = null, loading = null, failed = false;
  let resolveReady;
  const ready = new Promise(r => { resolveReady = r; });

  /* ───────────────────────── theme sampling ───────────────────────── */

  const TOKENS = {
    color: 'var(--scene-color, var(--accent))',
    color2: 'var(--scene-color-2, var(--accent-2))',
    ink: 'var(--scene-ink, var(--fg))',
    line: 'var(--scene-line, var(--muted))',
    bg: 'var(--scene-bg, var(--bg))',
    danger: 'var(--danger)',
  };
  const probe = doc.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none';
  for (const [k, v] of Object.entries(TOKENS)) {
    const i = doc.createElement('i');
    i.dataset.token = k;
    i.style.color = v;
    probe.append(i);
  }
  const pixel = Object.assign(doc.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgbCache = new Map();
  // Any CSS colour (oklch, color-mix, …) → sRGB 0–1, via the browser's own canvas conversion.
  function toRGB(css) {
    let rgb = rgbCache.get(css);
    if (rgb) return rgb;
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = '#000';
    pixel.fillStyle = css;
    pixel.fillRect(0, 0, 1, 1);
    const d = pixel.getImageData(0, 0, 1, 1).data;
    rgb = [d[0] / 255, d[1] / 255, d[2] / 255];
    if (rgbCache.size > 400) rgbCache.clear();
    rgbCache.set(css, rgb);
    return rgb;
  }

  const theme = {
    scene: 'none', material: 'glow', opacity: 1, density: 1, motion: 1, dark: true,
    colors: {}, // THREE.Color per token, mutated in place so materials can share them
  };
  const num = (v, fallback) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fallback; };

  function readTheme() {
    const cs = getComputedStyle(root);
    const word = (name, fallback) => cs.getPropertyValue(name).trim().replace(/^['"]|['"]$/g, '') || fallback;
    theme.scene = word('--scene', 'none');
    theme.opacity = num(cs.getPropertyValue('--scene-opacity'), 1);
    theme.density = Math.max(0, Math.min(2, num(cs.getPropertyValue('--scene-density'), 1)));
    theme.motion = Math.max(0, num(cs.getPropertyValue('--motion'), 1));
    const rgb = {};
    for (const i of probe.children) rgb[i.dataset.token] = toRGB(getComputedStyle(i).color);
    const [r, g, b] = rgb.bg;
    theme.dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
    theme.material = word('--scene-material', theme.dark ? 'glow' : 'solid');
    theme.rgb = rgb;
    if (THREE) for (const [k, v] of Object.entries(rgb)) {
      (theme.colors[k] ??= new THREE.Color()).setRGB(v[0], v[1], v[2], THREE.SRGBColorSpace);
    }
  }

  /* ───────────────────────── shared helpers for scenes ───────────────────────── */

  const approach = (cur, target, rate, dt) => reduced.matches ? target : cur + (target - cur) * (1 - Math.exp(-rate * dt));
  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
  const isOverview = () => root.classList.contains('overview');

  // Item state as the engine sets it: data-step → .on/.current, data-class → .down
  function status(el) {
    const cl = el.classList;
    return {
      on: isOverview() || !el.hasAttribute('data-step') || cl.contains('on'),
      current: cl.contains('current'),
      down: cl.contains('down'),
    };
  }

  let glowTex = null;
  function glowTexture() {
    if (glowTex) return glowTex;
    const c = Object.assign(doc.createElement('canvas'), { width: 128, height: 128 });
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.25, 'rgba(255,255,255,.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    glowTex = new THREE.CanvasTexture(c);
    glowTex.colorSpace = THREE.SRGBColorSpace;
    return glowTex;
  }

  function disposeTree(obj) {
    obj.traverse(o => {
      o.geometry?.dispose();
      for (const m of [o.material].flat().filter(Boolean)) {
        if (m.map && m.map !== glowTex) m.map.dispose();
        m.dispose();
      }
    });
  }

  const blending = () => theme.dark ? THREE.AdditiveBlending : THREE.NormalBlending;
  const mix = (out, a, b, t) => out.copy(a).lerp(b, t);

  function makeRenderer(maxRatio) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.maxRatio = maxRatio;
    return renderer;
  }

  const stageScale = () => num(root.style.getPropertyValue('--scale'), 1);

  /* ───────────────────────── backdrop presets ───────────────────────── */

  // Each preset builds into ctx.scene and returns { update(frame) }.
  // frame = { t, dt, progress, px, py } — progress is the eased slide position (index + build fraction).

  // nebula — glow: a deep particle field the camera flies through, one stretch per slide.
  presets.nebula = ({ scene, camera, slides }) => {
    const S = 14;
    const depth = slides * S + 120;
    const field = new THREE.Group();
    scene.add(field);
    const layers = [['color', 0.5, 0.95], ['color2', 0.38, 0.85], ['ink', 0.22, 0.6]].map(([token, size, opacity], k) => {
      const n = Math.round([900, 800, 1300][k] * theme.density);
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        pos[i * 3] = (Math.random() * 2 - 1) * 46;
        pos[i * 3 + 1] = (Math.random() * 2 - 1) * 28;
        pos[i * 3 + 2] = 12 - Math.random() * depth;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        size, map: glowTexture(), transparent: true, opacity, depthWrite: false,
        blending: blending(), color: theme.colors[token],
      });
      field.add(new THREE.Points(geo, mat));
      return { mat, size };
    });
    const clouds = [];
    const count = Math.max(3, Math.round(slides * 0.9 * theme.density));
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: glowTexture(), color: theme.colors[i % 2 ? 'color2' : 'color'], transparent: true,
        opacity: theme.dark ? 0.16 : 0.1, depthWrite: false, blending: blending(),
      });
      const s = new THREE.Sprite(mat);
      const side = i % 2 ? 1 : -1;
      s.position.set(side * (10 + Math.random() * 22), (Math.random() * 2 - 1) * 12, -8 - i * (depth / count));
      s.scale.setScalar(28 + Math.random() * 34);
      field.add(s);
      clouds.push(s);
    }
    scene.fog = new THREE.FogExp2(theme.colors.bg, 0.014);
    return {
      update({ t, progress, px, py }) {
        const m = theme.motion;
        camera.position.set(px * 1.6 * m, -py * 1.1 * m, 8 - progress * S * Math.min(1, m));
        camera.lookAt(camera.position.x * 0.3, camera.position.y * 0.3, camera.position.z - 30);
        field.rotation.z = Math.sin(t * 0.03) * 0.08 * m;
        layers.forEach(({ mat, size }, k) => { mat.size = size * (1 + 0.08 * Math.sin(t * (0.6 + k * 0.25) * m)); });
        clouds.forEach((c, i) => { c.material.rotation = t * 0.01 * m * (i % 2 ? 1 : -1); });
      },
    };
  };

  // lattice — wire: a drafting floor and wireframe solids scrolling past as the talk advances.
  presets.lattice = ({ scene, camera }) => {
    const CELL = 6, X = 72, NEAR = 12, FAR = -132, EYE = 9;
    const pts = [];
    for (let x = -X; x <= X; x += CELL) pts.push(x, 0, NEAR, x, 0, FAR);
    for (let z = NEAR; z >= FAR; z -= CELL) pts.push(-X, 0, z, X, 0, z);
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const floor = new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: theme.colors.line, transparent: true, opacity: 0.4, depthWrite: false }));
    floor.position.y = -8;
    scene.add(floor);

    const shapes = [];
    const geos = [
      new THREE.IcosahedronGeometry(1.6, 0), new THREE.BoxGeometry(2.2, 2.2, 2.2),
      new THREE.OctahedronGeometry(1.7, 0), new THREE.TetrahedronGeometry(1.8, 0),
      new THREE.CylinderGeometry(1.2, 1.2, 2.4, 8, 1),
    ];
    const n = Math.max(4, Math.round(10 * theme.density));
    for (let i = 0; i < n; i++) {
      const edges = new THREE.EdgesGeometry(geos[i % geos.length]);
      const mat = new THREE.LineBasicMaterial({ color: theme.colors[i % 3 ? 'color' : 'color2'], transparent: true, opacity: 0.85 });
      const mesh = new THREE.LineSegments(edges, mat);
      const side = i % 2 ? 1 : -1;
      // k keeps each solid in the outer part of the frame (|x| ≥ 0.6 × its distance), clear of slide content.
      mesh.userData = { side, k: 0.62 + Math.random() * 0.3, y: (Math.random() * 2 - 1) * 0.28, z: -i * ((NEAR - FAR) / n), spin: 0.1 + Math.random() * 0.2 };
      mesh.scale.setScalar(0.8 + Math.random() * 0.9);
      scene.add(mesh);
      shapes.push(mesh);
    }
    geos.forEach(g => g.dispose());
    scene.fog = new THREE.Fog(theme.colors.bg, 10, 75);
    const span = NEAR - FAR;
    return {
      update({ t, progress, px, py }) {
        const m = theme.motion;
        const travel = progress * 18 * Math.min(1, m);
        floor.position.z = travel % CELL;
        for (const s of shapes) {
          const u = s.userData;
          const z = FAR + ((u.z - FAR + travel) % span + span) % span, d = Math.max(2, EYE - z);
          s.position.set(u.side * u.k * d, u.y * d + Math.sin(t * 0.4 + u.k * 9) * 0.4 * m, z);
          // Fade solids out as they near the camera, so none grows across the slide.
          s.material.opacity = 0.85 * Math.max(0, Math.min(1, (d - 12) / 10));
          s.visible = s.material.opacity > 0.01;
          s.rotation.set(t * u.spin * m, t * u.spin * 0.7 * m, 0);
        }
        camera.position.set(px * 1.4 * m, 1 - py * 0.8 * m, EYE);
        camera.lookAt(camera.position.x * 0.2, -1, -24);
      },
    };
  };

  // facets — solid: calm low-poly stones drifting at the edges of the frame, lit softly.
  presets.facets = ({ scene, camera }) => {
    const group = new THREE.Group();
    scene.add(group);
    const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1.4);
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-4, 6, 5);
    scene.add(hemi, sun);
    const stones = [];
    const n = Math.max(5, Math.round(14 * theme.density));
    for (let i = 0; i < n; i++) {
      const geo = new THREE.IcosahedronGeometry(0.6 + Math.random() * 1.4, i % 3 === 0 ? 1 : 0);
      const mat = new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.85, metalness: 0, transparent: true });
      const mesh = new THREE.Mesh(geo, mat);
      const angle = (i / n) * Math.PI * 2 + Math.random() * 0.3;
      mesh.userData = { angle, r: 11 + Math.random() * 6, z: -4 - Math.random() * 14, accent: i % 5 === 0, spin: 0.05 + Math.random() * 0.12, bob: Math.random() * 6 };
      group.add(mesh);
      stones.push(mesh);
    }
    scene.fog = new THREE.Fog(theme.colors.bg, 14, 40);
    return {
      update({ t, progress, px, py }) {
        const m = theme.motion, c = theme.colors;
        hemi.color.copy(c.ink).lerp(c.bg, 0.6);
        hemi.groundColor.copy(c.bg);
        for (const s of stones) {
          const u = s.userData;
          mix(s.material.color, c.bg, u.accent ? c.color : c.ink, u.accent ? 0.55 : 0.08);
          s.position.set(Math.cos(u.angle) * u.r * 1.5, Math.sin(u.angle) * u.r * 0.75 + Math.sin(t * 0.3 + u.bob) * 0.3 * m, u.z);
          s.rotation.set(t * u.spin * m, t * u.spin * 1.3 * m, 0);
        }
        group.rotation.z = progress * 0.12 * Math.min(1, m);
        camera.position.set(px * 0.8 * m, -py * 0.5 * m, 10);
        camera.lookAt(0, 0, -8);
      },
    };
  };

  /* ───────────────────────── in-slide kinds ───────────────────────── */

  // globe — regions on a sphere, great-circle arcs between them, packets along live arcs.
  kinds.globe = ctx => {
    const { scene, camera, el, label, items } = ctx;
    const mat = theme.material;
    camera.position.set(0, 0, 4.4);
    const globe = new THREE.Group();
    scene.add(globe);

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.994, 64, 48),
      mat === 'solid' ? new THREE.MeshStandardMaterial({ roughness: 0.95 }) : new THREE.MeshBasicMaterial(),
    );
    globe.add(core);
    if (mat === 'solid') {
      const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1.5);
      const sun = new THREE.DirectionalLight(0xffffff, 1.7);
      sun.position.set(-3, 3, 4);
      scene.add(hemi, sun);
      ctx.lights = { hemi };
    }

    let surface;
    if (mat === 'glow') {
      const N = 2600, pos = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), th = i * 2.399963;
        pos.set([Math.cos(th) * r * 1.003, y * 1.003, Math.sin(th) * r * 1.003], i * 3);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      surface = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.022, color: theme.colors.line, transparent: true, opacity: 0.75, depthWrite: false }));
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: theme.colors.color, transparent: true, opacity: 0.3, depthWrite: false, blending: blending() }));
      halo.scale.setScalar(2.7);
      halo.renderOrder = -1;
      scene.add(halo);
    } else {
      const seg = [];
      const P = (lat, lon) => latLon(lat, lon, 1.002);
      for (let lat = -60; lat <= 60; lat += 30) for (let lon = 0; lon < 360; lon += 5) seg.push(...P(lat, lon).toArray(), ...P(lat, lon + 5).toArray());
      for (let lon = 0; lon < 360; lon += 30) for (let lat = -90; lat < 90; lat += 5) seg.push(...P(lat, lon).toArray(), ...P(lat + 5, lon).toArray());
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
      surface = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: theme.colors.line, transparent: true, opacity: mat === 'wire' ? 0.6 : 0.3 }));
    }
    globe.add(surface);

    const points = new Map();
    for (const it of items('[data-at]')) {
      const [lat, lon] = it.dataset.at.split(',').map(Number);
      const name = it.dataset.name || it.dataset.label || it.dataset.at;
      const pos = latLon(lat, lon, 1);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.024, 16, 12), new THREE.MeshBasicMaterial({ transparent: true }));
      dot.position.copy(pos);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.035, 0.045, 40), new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false }));
      ring.position.copy(pos).multiplyScalar(1.004);
      ring.lookAt(pos.clone().multiplyScalar(2));
      globe.add(dot, ring);
      points.set(name, { el: it, pos, dot, ring, a: 0, label: it.dataset.label ? label(it.dataset.label, it.dataset.detail) : null });
    }

    const arcs = [];
    for (const it of items('[data-arc]')) {
      const [from, to] = it.dataset.arc.split('>').map(s => s.trim());
      const a = points.get(from), b = points.get(to);
      if (!a || !b) { console.warn(`[deck] scene globe: arc "${it.dataset.arc}" names an unknown point (use its data-name or data-label)`); continue; }
      const angle = a.pos.angleTo(b.pos), lift = 0.08 + 0.32 * angle / Math.PI;
      const curvePts = [];
      for (let i = 0; i <= 48; i++) {
        const u = i / 48;
        curvePts.push(new THREE.Vector3().copy(a.pos).lerp(b.pos, u).normalize().multiplyScalar(1 + lift * Math.sin(Math.PI * u)));
      }
      const curve = new THREE.CatmullRomCurve3(curvePts);
      const TUB = 64, RAD = 6;
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, TUB, 0.0065, RAD, false), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: blending() }));
      tube.userData.per = RAD * 6;
      globe.add(tube);
      const packets = it.hasAttribute('data-flow') ? Array.from({ length: Number(it.dataset.packets) || 3 }, () => {
        const p = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 8), new THREE.MeshBasicMaterial({ transparent: true }));
        globe.add(p);
        return p;
      }) : [];
      arcs.push({ el: it, a, b, curve, tube, packets, draw: 0, TUB });
    }

    let yaw = 0.6, pitch = 0.3;
    const centroid = new THREE.Vector3(), n = new THREE.Vector3();
    return {
      update({ t, dt, px, py, colors: c }) {
        const m = theme.motion;
        if (mat === 'solid') { mix(core.material.color, c.bg, c.ink, 0.07); ctx.lights.hemi.groundColor.copy(c.bg); }
        else core.material.color.copy(c.bg);

        centroid.set(0, 0, 0);
        let focus = 0;
        for (const p of points.values()) {
          const s = status(p.el);
          p.a = approach(p.a, s.on ? 1 : 0, 5, dt);
          const tint = s.down ? c.danger : s.current ? c.color : c.ink;
          p.dot.material.color.copy(tint);
          p.dot.material.opacity = p.a;
          p.dot.scale.setScalar(0.001 + p.a);
          p.ring.material.color.copy(s.down ? c.danger : c.color);
          const pulse = reduced.matches ? 0.5 : (t * 0.8) % 1;
          p.ring.scale.setScalar(1 + (s.current ? pulse * 1.6 : 0));
          p.ring.material.opacity = p.a * (s.current ? 1 - pulse : 0.5);
          if (s.current) { centroid.add(p.pos); focus++; }
          p.state = s;
        }
        for (const arc of arcs) {
          const s = status(arc.el);
          arc.draw = approach(arc.draw, s.on ? 1 : 0, 2.2, dt);
          const steps = Math.floor(arc.draw * arc.TUB);
          arc.tube.geometry.setDrawRange(0, steps * arc.tube.userData.per);
          arc.tube.material.color.copy(s.down ? c.danger : s.current ? c.color : c.color2);
          arc.tube.material.opacity = s.down ? 0.9 : 0.85;
          arc.packets.forEach((p, i) => {
            const live = s.on && !s.down && arc.draw > 0.98;
            p.visible = live;
            if (!live) return;
            const u = reduced.matches ? (i + 0.5) / arc.packets.length : ((t * 0.35 * Math.max(0.3, m)) + i / arc.packets.length) % 1;
            p.position.copy(arc.curve.getPointAt(u));
            p.material.color.copy(c.ink);
          });
          if (s.current) { centroid.add(arc.a.pos).add(arc.b.pos); focus += 2; }
        }

        if (focus) {
          centroid.normalize();
          const targetYaw = -Math.atan2(centroid.x, centroid.z);
          const targetPitch = Math.max(-0.5, Math.min(0.5, Math.asin(centroid.y))) * 0.8;
          yaw += reduced.matches ? wrapAngle(targetYaw - yaw) : wrapAngle(targetYaw - yaw) * (1 - Math.exp(-1.8 * dt));
          pitch = approach(pitch, targetPitch, 1.8, dt);
        } else {
          if (!reduced.matches) yaw += dt * 0.12 * m;
          pitch = approach(pitch, 0.3, 1.5, dt);
        }
        globe.rotation.set(pitch, yaw, 0);
        // Fit the globe plus its highest arcs (radius ≈ 1.45) into the shorter side of the canvas.
        const dist = 1.45 / Math.tan(camera.fov * Math.PI / 360) / Math.min(1, camera.aspect);
        camera.position.set(px * 0.25 * m, -py * 0.2 * m, dist);
        camera.lookAt(0, 0, 0);
        globe.updateMatrixWorld();

        for (const p of points.values()) {
          if (!p.label) continue;
          n.copy(p.pos).applyQuaternion(globe.quaternion);
          p.label.toggle('current', p.state.current);
          p.label.toggle('down', p.state.down);
          p.label.place(n.clone().multiplyScalar(1.09), p.a > 0.5 && n.z > 0.2);
        }
      },
    };
  };

  // layers — an exploded stack of planes, one per data-layer, in source order from the top.
  kinds.layers = ctx => {
    const { scene, camera, label, items } = ctx;
    const mat = theme.material;
    const list = items('[data-layer]');
    const N = list.length, GAP = 0.62, W = 3.2, D = 2.1;
    const height = (N - 1) * GAP;
    camera.fov = 30;
    if (mat === 'solid') {
      const sun = new THREE.DirectionalLight(0xffffff, 1.8);
      sun.position.set(3, 6, 4);
      scene.add(new THREE.HemisphereLight(0xffffff, 0xffffff, 1.2), sun);
    }
    const slab = new THREE.BoxGeometry(W, 0.07, D);
    const edgesGeo = new THREE.EdgesGeometry(slab);
    const gridGeo = (() => {
      const pts = [];
      for (let x = -W / 2; x <= W / 2 + 1e-6; x += W / 8) pts.push(x, 0.036, -D / 2, x, 0.036, D / 2);
      for (let z = -D / 2; z <= D / 2 + 1e-6; z += D / 5) pts.push(-W / 2, 0.036, z, W / 2, 0.036, z);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      return g;
    })();
    const layers = list.map((it, i) => {
      const group = new THREE.Group();
      const fill = new THREE.Mesh(slab, mat === 'solid'
        ? new THREE.MeshStandardMaterial({ roughness: 0.8, transparent: true })
        : new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: mat === 'glow' ? blending() : THREE.NormalBlending }));
      const edges = new THREE.LineSegments(edgesGeo, new THREE.LineBasicMaterial({ transparent: true }));
      group.add(fill, edges);
      let grid = null;
      if (mat === 'wire') { grid = new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ transparent: true })); group.add(grid); }
      scene.add(group);
      return { el: it, group, fill, edges, grid, y: height / 2 - i * GAP, a: 0, lift: 0, label: label(it.dataset.layer, it.dataset.detail, 'side') };
    });
    const corner = new THREE.Vector3();
    return {
      update({ t, dt, px, py, colors: c }) {
        const m = theme.motion;
        const any = layers.some(l => status(l.el).current);
        for (const l of layers) {
          const s = status(l.el);
          l.a = approach(l.a, s.on ? 1 : 0, 4, dt);
          l.lift = approach(l.lift, s.current ? 0.12 : 0, 5, dt);
          const dim = any && !s.current ? 0.45 : 1;
          const tint = s.down ? c.danger : s.current ? c.color : c.color2;
          l.group.position.y = l.y + (1 - l.a) * 1.4 + l.lift;
          l.group.visible = l.a > 0.01;
          if (mat === 'solid') { mix(l.fill.material.color, c.bg, s.current || s.down ? tint : c.ink, s.current || s.down ? 0.75 : 0.1); l.fill.material.opacity = l.a; }
          else if (mat === 'wire') { l.fill.material.color.copy(c.bg); l.fill.material.opacity = 0.85 * l.a; }
          else { l.fill.material.color.copy(tint); l.fill.material.opacity = (s.current ? 0.22 : 0.1) * l.a * dim; }
          l.edges.material.color.copy(mat === 'solid' && !s.current ? c.line : tint);
          l.edges.material.opacity = l.a * dim;
          if (l.grid) { l.grid.material.color.copy(c.line); l.grid.material.opacity = 0.35 * l.a * dim; }
          corner.set(W / 2, 0, D / 2).add(l.group.position);
          l.label.toggle('current', s.current);
          l.label.toggle('down', s.down);
          l.label.place(corner, l.a > 0.5);
        }
        const sway = reduced.matches ? 0 : Math.sin(t * 0.18) * 0.12 * m;
        const ang = 0.72 + sway + px * 0.1 * m, dist = 7.4 + height * 1.1;
        camera.position.set(Math.sin(ang) * dist, dist * 0.52 - py * 0.3 * m, Math.cos(ang) * dist);
        camera.lookAt(0.35, 0, 0);
      },
    };
  };

  // bars — 3D bars whose heights tween to numbers or state paths (polls, live counters).
  kinds.bars = ctx => {
    const { el, scene, camera, label, items } = ctx;
    const mat = theme.material;
    const list = items('[data-bar]');
    const N = list.length, BW = 0.62, GAP = 0.5, MAXH = 2.2;
    const total = N * BW + (N - 1) * GAP;
    camera.fov = 32;
    if (mat === 'solid') {
      const sun = new THREE.DirectionalLight(0xffffff, 1.8);
      sun.position.set(-3, 6, 5);
      scene.add(new THREE.HemisphereLight(0xffffff, 0xffffff, 1.2), sun);
    }
    const box = new THREE.BoxGeometry(BW, 1, BW).translate(0, 0.5, 0);
    const boxEdges = new THREE.EdgesGeometry(box);
    const floorPts = [];
    const fw = total / 2 + 0.8;
    for (let x = -fw; x <= fw + 1e-6; x += 0.4) floorPts.push(x, 0, -1.2, x, 0, 1.2);
    for (let z = -1.2; z <= 1.2 + 1e-6; z += 0.4) floorPts.push(-fw, 0, z, fw, 0, z);
    const floorGeo = new THREE.BufferGeometry();
    floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(floorPts, 3));
    const floor = new THREE.LineSegments(floorGeo, new THREE.LineBasicMaterial({ transparent: true, opacity: 0.35 }));
    scene.add(floor);

    const valueOf = it => {
      const raw = it.dataset.value ?? '0';
      const v = Number.isFinite(Number(raw)) ? Number(raw) : Number(deck.get(raw));
      return Number.isFinite(v) ? v : 0;
    };
    const bars = list.map((it, i) => {
      const group = new THREE.Group();
      group.position.x = -total / 2 + BW / 2 + i * (BW + GAP);
      const fill = new THREE.Mesh(box, mat === 'solid'
        ? new THREE.MeshStandardMaterial({ roughness: 0.7, transparent: true })
        : new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: mat === 'glow' ? blending() : THREE.NormalBlending }));
      const edges = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ transparent: true }));
      group.add(fill, edges);
      scene.add(group);
      return { el: it, group, fill, edges, h: 0, a: 0, name: label(it.dataset.bar, null, 'below'), value: label('0', null, 'value') };
    });
    const at = new THREE.Vector3();
    return {
      update({ t, dt, px, py, colors: c }) {
        const m = theme.motion;
        floor.material.color.copy(c.line);
        const values = bars.map(b => valueOf(b.el));
        const max = Number(el.dataset.max) || Math.max(1, ...values);
        const lead = values.indexOf(Math.max(...values));
        const anyCurrent = bars.some(b => status(b.el).current);
        bars.forEach((b, i) => {
          const s = status(b.el);
          b.a = approach(b.a, s.on ? 1 : 0, 4, dt);
          b.h = approach(b.h, s.on ? values[i] : 0, 3, dt);
          const hot = anyCurrent ? s.current : i === lead && values[i] > 0;
          const tint = s.down ? c.danger : hot ? c.color : c.color2;
          const h = Math.max(0.001, (b.h / max) * MAXH);
          b.fill.scale.y = b.edges.scale.y = h;
          b.group.visible = b.a > 0.01;
          if (mat === 'solid') { mix(b.fill.material.color, c.bg, hot || s.down ? tint : c.ink, hot || s.down ? 0.8 : 0.18); b.fill.material.opacity = b.a; }
          else if (mat === 'wire') { b.fill.material.color.copy(c.bg); b.fill.material.opacity = 0.8 * b.a; }
          else { b.fill.material.color.copy(tint); b.fill.material.opacity = (hot ? 0.3 : 0.14) * b.a; }
          b.edges.material.color.copy(mat === 'solid' && !hot ? c.line : tint);
          b.edges.material.opacity = b.a;
          const unit = b.el.dataset.unit ?? el.dataset.unit ?? '';
          b.value.text(Math.round(b.h).toLocaleString() + unit);
          b.value.toggle('current', hot);
          b.name.toggle('current', hot);
          at.set(b.group.position.x, h + 0.08, BW / 2);
          b.value.place(at, b.a > 0.5);
          at.set(b.group.position.x, -0.05, BW / 2 + 0.25);
          b.name.place(at, b.a > 0.5);
        });
        const sway = reduced.matches ? 0 : Math.sin(t * 0.2) * 0.1 * m;
        const ang = 0.38 + sway + px * 0.08 * m, dist = Math.max(5.6, total * 1.45);
        camera.position.set(Math.sin(ang) * dist, 2.1 - py * 0.2 * m, Math.cos(ang) * dist);
        camera.lookAt(0, 1.05, 0);
      },
    };
  };

  function latLon(lat, lon, r) {
    const phi = (90 - lat) * Math.PI / 180, th = (lon + 180) * Math.PI / 180;
    return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
  }

  /* ───────────────────────── backdrop controller ───────────────────────── */

  const bd = { name: 'none', renderer: null, scene: null, camera: null, preset: null };

  function buildBackdrop() {
    if (bd.renderer) {
      disposeTree(bd.scene);
      bd.renderer.dispose();
      bd.renderer.domElement.remove();
      Object.assign(bd, { renderer: null, scene: null, camera: null, preset: null });
    }
    bd.name = theme.scene;
    bd.material = theme.material;
    bd.density = theme.density;
    if (bd.name === 'none' || !THREE) return;
    const make = presets[bd.name];
    if (!make) { console.warn(`[deck] scene: unknown --scene "${bd.name}" (use none, ${Object.keys(presets).join(', ')})`); return; }
    const renderer = makeRenderer(1.5);
    renderer.domElement.className = 'scene-backdrop';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    const host = doc.querySelector('.backdrop') || doc.body;
    host.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 400);
    Object.assign(bd, { renderer, scene, camera });
    bd.preset = make({ THREE, scene, camera, renderer, theme, slides: deck.slides.length, glowTexture });
    sizeBackdrop();
  }

  function sizeBackdrop() {
    if (!bd.renderer) return;
    bd.renderer.setPixelRatio(Math.min(bd.renderer.maxRatio, devicePixelRatio || 1));
    bd.renderer.setSize(innerWidth, innerHeight, false);
    bd.camera.aspect = innerWidth / innerHeight;
    bd.camera.updateProjectionMatrix();
  }

  /* ───────────────────────── in-slide controller ───────────────────────── */

  const live = new Map(); // .scene element → instance
  const warned = new Set();

  function ensure(el) {
    let inst = live.get(el);
    if (inst && inst.material === theme.material) { inst.size(); return inst; }
    if (inst) release(el);
    const name = el.dataset.scene;
    const kind = kinds[name];
    if (!kind) {
      if (!warned.has(name)) console.warn(`[deck] scene: unknown data-scene "${name}" (use ${Object.keys(kinds).join(', ')} or deck.scene.define)`);
      warned.add(name);
      return null;
    }
    const renderer = makeRenderer(2);
    const canvas = renderer.domElement;
    canvas.className = 'scene-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', el.getAttribute('aria-label') || name);
    const layer = Object.assign(doc.createElement('div'), { className: 'scene-labels' });
    layer.setAttribute('aria-hidden', 'true');
    el.prepend(canvas);
    el.append(layer);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
    const v = new THREE.Vector3();
    const labels = [];
    const ctx = {
      THREE, el, scene, camera, renderer, theme, reduced, deck, status, approach, glowTexture,
      items: sel => $$(`:scope > ${sel}`, el),
      label(text, detail, cls = '') {
        const span = doc.createElement('span');
        span.className = `scene-label ${cls}`.trim();
        const main = doc.createElement('b');
        main.textContent = text;
        span.append(main);
        if (detail) span.append(Object.assign(doc.createElement('small'), { textContent: detail }));
        layer.append(span);
        const handle = {
          text: t => { if (main.textContent !== t) main.textContent = t; },
          toggle: (c, on) => span.classList.toggle(c, !!on),
          place(world, visible) {
            camera.updateMatrixWorld();
            v.copy(world).project(camera);
            // Off-canvas anchors hide too, so a label never floats over the slide's text.
            const show = visible && v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
            span.style.opacity = show ? '' : '0';
            if (!show) return;
            const x = Math.round((v.x + 1) / 2 * el.clientWidth), y = Math.round((1 - v.y) / 2 * el.clientHeight);
            span.style.translate = `${x}px ${y}px`;
          },
        };
        labels.push(span);
        return handle;
      },
    };
    let impl;
    try { impl = kind(ctx) || {}; }
    catch (e) { console.error(`[deck] scene "${name}" failed to build:`, e); renderer.dispose(); canvas.remove(); layer.remove(); return null; }
    inst = {
      el, scene, camera, renderer, impl, material: theme.material, layer, used: performance.now(),
      size() {
        const w = el.clientWidth, h = el.clientHeight;
        if (!w || !h) return;
        renderer.setPixelRatio(Math.min(renderer.maxRatio, (devicePixelRatio || 1) * stageScale()));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      },
    };
    el.dataset.sceneState = 'live';
    live.set(el, inst);
    inst.size();
    // Keep WebGL contexts bounded: release the least recently shown scene.
    if (live.size > MAX_LIVE) {
      const [oldest] = [...live.values()].filter(i => i !== inst).sort((a, b) => a.used - b.used);
      release(oldest.el);
    }
    return inst;
  }

  function release(el) {
    const inst = live.get(el);
    if (!inst) return;
    inst.impl.dispose?.();
    disposeTree(inst.scene);
    inst.renderer.dispose();
    inst.renderer.forceContextLoss?.();
    inst.renderer.domElement.remove();
    inst.layer.remove();
    delete el.dataset.sceneState;
    live.delete(el);
  }

  // The overview shows every slide at once, so every scene renders there (fully built).
  const activeScenes = () => {
    if (isOverview()) return $$('[data-scene]').slice(0, MAX_LIVE);
    const slide = deck.slides[deck.index];
    return slide ? $$('[data-scene]', slide) : [];
  };

  /* ───────────────────────── frame loop ───────────────────────── */

  let raf = 0, last = 0, settleUntil = 0, progress = null;

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    const t = now / 1000;
    const body = doc.body.style;
    const px = num(body.getPropertyValue('--px'), 0), py = num(body.getPropertyValue('--py'), 0);
    const steps = deck.index >= 0 ? deck.stepCount(deck.index) : 0;
    const target = Math.max(0, deck.index) + (steps ? deck.step / steps * 0.6 : 0);
    progress = progress == null ? target : approach(progress, target, 1.4, dt);
    const f = { t, dt, progress, px, py, colors: theme.colors };

    if (bd.preset) {
      bd.renderer.domElement.style.opacity = theme.opacity;
      bd.scene.fog?.color.copy(theme.colors.bg);
      bd.preset.update(f);
      bd.renderer.render(bd.scene, bd.camera);
    }
    for (const el of activeScenes()) {
      const inst = live.get(el) || ensure(el);
      if (!inst) continue;
      inst.used = now;
      inst.impl.update?.(f);
      inst.renderer.render(inst.scene, inst.camera);
    }
    raf = (!reduced.matches || now < settleUntil) && !failed ? requestAnimationFrame(frame) : 0;
  }

  function kick(ms = 600) {
    if (!THREE || failed) return;
    settleUntil = Math.max(settleUntil, performance.now() + ms);
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }

  /* ───────────────────────── boot ───────────────────────── */

  const needsThree = () => theme.scene !== 'none' || !!doc.querySelector('[data-scene]');

  function fail(reason) {
    if (failed) return;
    failed = true;
    root.classList.add('scene-failed');
    for (const el of $$('[data-scene]')) el.dataset.sceneState = 'failed';
    console.warn(`[deck] scene: ${reason}. 3D layers are off; the theme's CSS backdrop and the scenes' aria-label fallbacks show instead.`);
  }

  function load() {
    return loading ??= import(THREE_URL).then(mod => {
      // Probe WebGL once before anything depends on it.
      const test = doc.createElement('canvas');
      if (!(test.getContext('webgl2') || test.getContext('webgl'))) throw new Error('WebGL is not available in this browser');
      THREE = mod;
      readTheme();
      return THREE;
    }).catch(e => { fail(e?.message?.startsWith('WebGL') ? e.message : `could not load three.js from ${THREE_URL} (offline?)`); return null; });
  }

  const deckStarted = new Promise(r => {
    if (deck.index >= 0) return r();
    let done = false;
    deck.on('enter', () => { if (!done) { done = true; r(); } });
  });

  async function boot() {
    doc.body.append(probe);
    readTheme();
    if (needsThree()) {
      await load();
      if (THREE) {
        buildBackdrop();
        await deckStarted;
        last = performance.now();
        frame(last); // first frame synchronously, so ready means "pixels on screen"
        kick(800);
      }
    }
    resolveReady();
    // Watch the theme: hue sweeps, theme swaps and token edits all arrive here.
    setInterval(() => {
      if (failed) return;
      readTheme();
      if (!THREE) { if (needsThree()) load().then(m => { if (m) { buildBackdrop(); kick(); } }); return; }
      if (theme.scene !== bd.name || (bd.preset && theme.density !== bd.density) || (bd.preset && theme.material !== bd.material)) buildBackdrop();
      for (const [el, inst] of live) if (inst.material !== theme.material) release(el);
      kick(250);
    }, 120);
  }

  deck.on('enter', () => kick(1500)).on('step', () => kick(1500)).on('change', () => kick(900));
  addEventListener('resize', () => { sizeBackdrop(); for (const el of activeScenes()) live.get(el)?.size(); kick(); });
  reduced.addEventListener?.('change', () => kick());
  new MutationObserver(() => { for (const el of activeScenes()) live.get(el)?.size(); kick(1500); })
    .observe(root, { attributeFilter: ['class'] });

  deck.scene = {
    ready,
    get theme() { return theme; },
    define(name, fn) { kinds[name] = fn; return deck.scene; },
    backdrop(name, fn) { presets[name] = fn; if (theme.scene === name && THREE) buildBackdrop(); return deck.scene; },
    kick,
  };

  // After the page's own script has had a chance to define kinds and presets.
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => setTimeout(boot));
  else setTimeout(boot);
})();
