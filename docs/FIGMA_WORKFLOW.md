# Figma reference (historical)

The first Wander screens were designed in Figma (`https://www.figma.com/design/PYB2sWoeI5mCYSt1RSUcxg/Wander`) and then built in code.
**Figma is no longer the source of truth and there is no Figma-first rule.** Design changes are made directly in code; new UI does not need a Figma frame or an entry in `figma.map.json`.

This page is kept so the original mapping is still easy to find.

## Where the original Figma values ended up
| Figma | Code (now the source of truth) |
|---|---|
| Colors (sun `#f8ebb5`, cream `#fffaea`, sea `#57b1a8`, sunset `#f37521`, ink `#422f0e`) | `@theme` in `src/styles/index.css` → Tailwind classes (`bg-sea`, `text-ink`…) |
| Radii (pill / card 28 / panel 32), shadows, top-bar height, Fredoka font | same `@theme` block |
| Icons | `src/icons/figmaIcons.ts` (originally exported from Figma; stroke = `currentColor`). Add new icons there directly. |
| Original screen/component → file mapping | `figma.map.json` (historical) |
| Demo content (Pacific Coast trip, budget numbers) | `src/collab/seed.ts` |

## Known differences from the original frames
- Yjs relay instead of Liveblocks (see README).
- Itinerary uses timed stops like the frames, not Morning/Afternoon/Evening slots from the requirements doc.
- Guest sign-in asks for a display name (needed for cursors/votes).
- Widgets have a delete button; the map widget, AI generator, deal scraper, availability calendar, hosted claim/guest screens and poll deadlines were built without Figma frames.
- Brand rasters (`src/assets/brand/` — wordmark, logo-lockup, pin) were exported from Figma; replace the files directly to update them.
