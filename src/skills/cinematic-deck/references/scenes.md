# 3D scenes

Optional three.js layers from `deck/scene.js` and `deck/scene.css`. The theme decides how they look; the slides decide what they show. A deck with no `--scene` backdrop and no `[data-scene]` element never loads three.js. The stack, regions and poll-3d slides in `references/showcase.html` are working references; press `T` on them to see one scene in three themes.

## How the theme drives 3D

The 3D layer reads the theme's tokens, so a theme change restyles the 3D world without a slide edit:

| Token | Values | Default |
|---|---|---|
| `--scene` | Backdrop preset: `none` · `nebula` · `lattice` · `facets` | `none` |
| `--scene-material` | Look of in-slide scenes: `glow` · `wire` · `solid` | `glow` on a dark `--bg`, `solid` on a light one |
| `--scene-opacity` | Backdrop canvas opacity, 0–1 | `1` |
| `--scene-density` | Amount of backdrop geometry, 0–2 | `1` |
| `--scene-color` `--scene-color-2` `--scene-ink` `--scene-line` `--scene-bg` | Colours | `--accent` `--accent-2` `--fg` `--muted` `--bg` |

The engine samples colours several times a second, so 3D follows `data-hue` sweeps, state-driven hues and theme swaps. `--motion` scales every 3D movement; at 0 the scenes hold still.

Match the preset and material to the theme's character (see the theming reference):

| Character | `--scene` | `--scene-material` | Example theme |
|---|---|---|---|
| Cinematic | `nebula`: a particle field the camera flies through, one stretch per slide | `glow`: points, halos, additive light | `nocturne.css` |
| Technical | `lattice`: a drafting floor with wireframe solids that pass as the talk advances | `wire`: edges and graticules | `blueprint.css` |
| Calm / corporate | `none`, or `facets`: low-poly stones drifting at the edges | `solid`: matte, softly lit | `plain.css` |
| Editorial | `none` or `facets` at `--scene-opacity: .5` | `solid` | none |

The backdrop canvas sits above the `.backdrop` background and below its layers (orbs, vignette, grain), so a CSS backdrop and a 3D preset combine. The camera moves with the slide index, so the world advances with the story. Lower `--scene-opacity` when the backdrop competes with text.

## In-slide scenes

```html
<div data-scene="globe" aria-label="Primary in Dublin replicating to Virginia" style="height: 860px">
  <b data-at="53.3,-6.3" data-label="eu-west" data-detail="primary" data-step="1" data-class="down: primaryDown"></b>
  <b data-at="39,-77.5" data-label="us-east" data-detail="replica" data-step="2"></b>
  <b data-arc="eu-west>us-east" data-flow data-step="3"></b>
</div>
```

- The scene is an element with `data-scene="kind"` and a required `aria-label`. The label is the text alternative and the offline fallback. Size it in stage px with `style="height: …"` (default 640 px, full width). On a `.slide.full` the scene fills the remaining height.
- Its items are hidden child elements, so the engine's vocabulary applies to them: `data-step` builds them in, `.current` (the newest step) takes the accent and draws the camera, and `data-class="down: path"` marks one as failed (`--danger`).
- Labels are HTML, in the theme's fonts and colours. Keep them short (2–3 words, plus a `data-detail` line).

| Kind | Items | Behaviour |
|---|---|---|
| `globe` | `data-at="lat,lon"` with `data-label` (and optional `data-name`, `data-detail`). `data-arc="a>b"` names two points; `data-flow` adds packets, `data-packets="n"` sets the count. | Arcs draw in as their step arrives. The globe turns to face the current items and spins slowly when there are none. A `.down` arc turns red and stops its packets. |
| `layers` | `data-layer="Name"` with `data-detail`, top to bottom in source order | An exploded stack. Each layer drops in on its step; the current one lifts and takes the accent, and the others dim. |
| `bars` | `data-bar="Name"` with `data-value` (a number or a state path such as `votes.push`); optional `data-unit`, and `data-max` on the scene | Heights tween to live state, so polls and counters update during the talk. The leader (or the current bar) takes the accent. |

## Pacing with 3D

- **3D earns its place** when depth or a spherical layout carries meaning: geography and latency (globe), layering and dependency (layers), a live comparison (bars). Plain diagrams stay 2D.
- **One scene per slide.** Up to six scenes stay live; older ones are released and rebuilt when shown again.
- **Same builds as everything else.** One item per step, with a `.captions.swap` that names each step.
- **Pair a scene with text** in a `.split` slide, or give it the slide below a heading. Keep text off the canvas.

## Custom kinds and presets

Register them in the deck script. Both run after three.js loads:

```js
deck.scene.define('orbit', ({ THREE, scene, camera, el, theme, items, label, status, approach }) => {
  const mesh = new THREE.Mesh(new THREE.TorusKnotGeometry(.8, .25, 128, 16), new THREE.MeshBasicMaterial({ wireframe: theme.material === 'wire' }));
  scene.add(mesh);
  camera.position.z = 4;
  return { update({ t, dt, colors }) { mesh.material.color.copy(colors.color); mesh.rotation.y = t * .3 * theme.motion; } };
});
deck.scene.backdrop('rain', ({ THREE, scene, camera, theme, slides }) => ({ update({ t, progress, px, py }) { … } }));
```

- `update` receives `{ t, dt, progress, px, py, colors }`. `colors` holds live `THREE.Color`s for `color color2 ink line bg danger`. `progress` is the eased slide position, and `px`/`py` the pointer parallax (−1 to 1).
- Helpers: `items(':scope selector')`, `status(el)` → `{ on, current, down }`, `label(text, detail, 'side'|'below'|'value')` → `{ place(vec3, visible), text(), toggle(cls, on) }`, `approach(current, target, rate, dt)`. `approach` snaps under reduced motion.
- Read `theme.material` to choose between glow, wire and solid looks. Use `theme.dark` to choose additive or normal blending.

## Offline and loading

three.js loads from a pinned CDN on first use, so 3D needs a network connection. Without one (or without WebGL), the engine logs a `[deck] scene:` warning. The theme's CSS backdrop stays, and each scene shows its `aria-label` in a dashed frame. To present offline, serve the deck over `http://` and point the loader at a local copy of `three.module.min.js` and the `three.core.js` it imports, side by side: `<script src="deck/scene.js" data-three="vendor/three.module.min.js">`. Browsers refuse ES modules from `file://`, so a local copy needs a server. The checker waits for `deck.scene.ready` and reports a failed load as a console problem.
