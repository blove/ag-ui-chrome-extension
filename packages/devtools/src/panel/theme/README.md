# Panel theme

`threadplane-tokens.css` is a hand-made copy of the Threadplane design tokens the panel uses. It has
two sections:

- **Section 1** comes from `@threadplane/design-tokens`. Its header names the source files and the
  monorepo commit they were read at.
- **Section 2** is local to this extension. The tokens package has no value for these.

## Re-syncing section 1

Nothing checks this copy against the monorepo, so it is a manual step.

1. Open `libs/design-tokens/src/lib/base.ts`, `light.ts` and `dark.ts` in the Threadplane monorepo at
   the newer commit.
2. Copy each changed value into section 1, in the light and the dark block. The sources write
   `rgb(r, g, b)`; this file writes hex.
3. Make the same change in the table in `tokens.test.ts`.
4. Update the commit in the section 1 header.
5. Run `pnpm test`.

| Token | Source name |
|---|---|
| `--tp-canvas`, `--tp-surface`, `--tp-surface-tinted`, `--tp-surface-dim` | `canvas`, `surface`, `surfaceTinted`, `surfaceDim` |
| `--tp-border`, `--tp-border-strong` | `border`, `borderStrong` |
| `--tp-text`, `--tp-text-secondary`, `--tp-text-muted` | `textPrimary`, `textSecondary`, `textMuted` |
| `--tp-signal`, `--tp-scope`, `--tp-alert`, `--tp-ink`, `--tp-chat-purple` | `brand.signal`, `brand.scope`, `brand.alert`, `brand.ink`, `brand.chatPurple` |
