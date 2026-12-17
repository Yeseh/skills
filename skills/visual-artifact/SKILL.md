---
name: visual-artifact
description: Build polished, shareable HTML reports, plans, and documentation from reusable visual components. 
disable-model-invocation: false 
---

# Visual Artifact

Use this skill explicitly when the user needs a polished HTML report, implementation plan, or stakeholder-facing documentation. Build a JSON manifest from an ordered list of components, then use the bundled renderer. Do not hand-author a new HTML design.

## Workflow

1. Determine the artifact’s audience, purpose, title, status, and required sections from the request and repository context.
2. Gather only the source material needed for the artifact. Preserve factual distinctions between confirmed facts, recommendations, assumptions, and open questions.
3. Copy `examples/artifact.json` to a temporary manifest and compose its ordered `components` list. Keep components independently renderable and give each a stable `id`.
4. Run `node <skill-directory>/scripts/render.mjs <manifest.json> [output.html]`. It applies the project brand automatically (see Project branding). The renderer inlines the predefined component runtime, styles, OpenAPI JSON, and local images into one self-contained HTML file.
5. Save reports and plans under `docs/artifacts/` unless the user names another destination.
6. Open the artifact when a local desktop is available and provide its absolute path. If it cannot be opened automatically, still provide the path.

## Component model

Represent the document as an ordered tree in the JSON manifest. Every component has a `type`, stable lowercase kebab-case `id`, and type-specific properties:

- `section`: A titled container with an ordered `children` list. Sections may nest; leaf components may not contain children.
- `prose`: Markdown-like headings, paragraphs, bold, italic, links, lists, blockquotes, and inline code. Raw HTML is always escaped.
<<<<<<< Updated upstream:skills/visual-artifact/SKILL.md
- `code`: Source, commands, diffs, or terminal output. Set `content`, optional `language`, `filename`, `copy`, `lineNumbers`, `highlights`, and `mode` (`plain`, `diff`, or `terminal). Syntax highlighting applies when `language` is `javascript` or `ts`/`typescript`/`tsx`/`jsx`, `json`, `shell` (`sh`, `bash`, `zsh`, `console`), `python`, `css`, or `sql`. Other languages and `diff` render plain. Highlighting is visual only: copied text is always the exact `content`.
=======
- `code`: Source, commands, diffs, or terminal output. Set `content`, optional `language`, `filename`, `copy`, `lineNumbers`, `highlights`, and `mode` (`plain`, `diff`, or `terminal`). Syntax highlighting applies when `language` is `javascript` or `ts`/`typescript`/`tsx`/`jsx`, `json`, `shell` (`sh`, `bash`, `zsh`, `console`), `python`, `css`, or `sql`. Other languages and `diff` render plain. Highlighting is visual only: copied text is always the exact `content`.
>>>>>>> Stashed changes:.agents/skills/visual-artifact/SKILL.md
- `callout`: A title and Markdown-like body with a generic `tone`: `neutral`, `info`, `success`, `warning`, or `danger`.
- `table`: Structured `columns` and object or array `rows`.
- `steps`: An ordered `items` list with title, description, and `complete`, `current`, or `pending` status.
- `image`: An embedded screenshot or diagram with alt text, caption, and optional title.
- `openapi`: A specialized API reference. Set `source` to local OpenAPI JSON or set `spec` to an object; optionally provide `paths`.
- `metric`: A row of labelled figures. `items` hold `label`, `value`, optional `delta`, and optional `tone` (one of the five tones).
- `timeline`: Dated events in order. `items` hold `date`, `title`, optional `description`, and `status` (`complete`, `current`, or `pending`).
- `checklist`: Items with a `state` of `done`, `open`, or `blocked`, plus `label` and optional `note`. Rendered as static, disabled checkboxes.
- `comparison`: Side-by-side `options`, each with `name`, optional `summary`, `pros` and `cons` string arrays, and optional `recommended`.
- `file-tree`: `entries` of `path` and optional `change` (`added`, `modified`, `removed`, or `unchanged`). The tree is built from the paths.
- `accordion`: Collapsible `items` of `title`, Markdown `markdown`, and optional `open`. Uses native `<details>`, so it works without script.

Premade layouts built from these types live in `examples/recipes/`: copy the closest recipe and adapt it rather than starting from scratch.

Use `examples/artifact.json` as the manifest reference. Compose purpose-specific artifacts from this grammar instead of inventing report-specific types. If a genuinely reusable visual primitive is missing, extend `assets/components.js` and `assets/styles.css` so future artifacts inherit it.

## Visual system

The default style is flat: square corners and no shadows. The `radius` and `shadow` tokens default to `0px` and `none`; a brand or manifest may set them deliberately.

The predefined implementation lives in `assets/components.js` and `assets/styles.css`. Reuse it unchanged for normal artifacts. It defines standard custom elements for every visual grammar type.

Supported theme tokens are `accent`, `accent-soft`, `on-accent-soft`, `background`, `surface`, `text`, `muted`, `border`, `success`, `warning`, `danger`, `code-bg`, `code-text`, `radius`, `shadow`, `font-body`, `font-mono`, `hero-background`, `hero-text`, and `logo-height`. When only `accent-soft` is set, `on-accent-soft` is derived for readable contrast; set both to take explicit control. Omit tokens to retain the defaults.

## Project branding

A project can white-label every artifact with a brand file. The renderer uses the first one it finds:

1. `--brand <path>` on the command line
2. The `VISUAL_ARTIFACT_BRAND` environment variable
3. The nearest `.visual-artifact/brand.json` above the manifest, then above the working directory

Pass `--no-brand` to ignore it. The renderer prints the brand path it used to stderr.

Before composing an artifact, check for a brand file. If one exists, leave the manifest's `theme` out so the brand applies unchanged; a manifest `theme` overrides brand tokens and should only be used for a deliberate one-off. Never edit `assets/` to apply project branding.

The brand file supports these fields; all are optional, and paths resolve relative to the brand file. See `examples/brand/` for a complete example.

- `name`: Organisation or product name, used as the logo's alt text.
- `logo`: Local image (SVG, PNG, JPEG, GIF, or WebP), embedded in the header.
- `kind`: Default header eyebrow when the manifest has no `kind`.
- `footer`: Text appended to the footer, such as a copyright or classification notice.
- `theme`: Theme tokens for light mode (and dark mode unless overridden).
- `darkTheme`: Theme tokens applied when the reader prefers a dark colour scheme.
- `css`: Local stylesheet appended after the base styles, for anything tokens cannot express. Prefer tokens.

## OpenAPI rendering

If an OpenAPI specification changed or is provided, point the component at the actual JSON document rather than inventing an API summary. Convert YAML to JSON with the project’s existing tooling first; the dependency-free renderer intentionally accepts JSON only. Use `paths` when the request concerns selected operations.

## Commands and sharing

Copyable code must preserve its content exactly. Keep secrets out of commands and output; use documented environment-variable placeholders such as `$API_TOKEN` and label required setup. Copy buttons must work without a network connection.

The final artifact must stand alone when emailed or opened from a local file. Include a compact header with title, purpose, generated date, and status; a table of contents for multi-section artifacts; and a footer identifying the source/revision when known. Avoid embedding private source material or credentials.

## Quality bar

Before handing off, run the renderer and inspect the generated HTML for the expected title, components, embedded assets, and absence of secret values. Open it at narrow and wide widths when browser tooling is available. Never replace renderer failures with hand-written HTML.
