# "Nacre" design system

The approved mockups are the reference:
- `docs/design/AlteraFacies_1_clinic_desktop.jpg`: screens 1–5
- `docs/design/AlteraFacies_2_mobile_ipad_patient.jpg`: screens 6–13
- `docs/design/AlteraFacies_3_growth_founder.jpg`: screens 14–19

The faces in picture 3 are older placeholders. The real-photo style of pictures 1 and 2 is the reference for every face.

## Screens
1. Home · Daily Briefing
2. 3D Face Studio (dark theatre). It includes the "Rosto" selector: patient's real 3D · Modelo feminino · Modelo masculino.
3. Face AI · analysis and proposals
4. Patient record · Beauty Passport
5. Beauty Plan (what the patient receives)
6. iPhone · 3D scan
7. iPad · AR Live Muscle Mirror
8. iPhone · Voice Clinic
9. iPhone · Emergency Assist
10. iPad · Secretary AI inbox (WhatsApp: own Meta number or via the platform)
11. Patient · Beauty Passport
12. Patient · Care AI follow-up
13. iPhone · Copilot
14. Pre-marketing page
15. Founder · plans and promotions
16. Partners and affiliates
17. Sales agents and workers
18. Support center
19. Founder overview

## Colours

**Light (clinic work)**

| Token | Hex | Use |
|---|---|---|
| porcelain | #F4F0EB | app background |
| porcelain-2 | #EEE8E1 | |
| card | #FFFFFF | |
| line | #E7E0D8 | |
| line-2 | #F0EBE5 | |
| ink | #16171C | text and primary buttons |
| ink-2 | #3A3B44 | |
| muted | #77737E | |
| muted-2 | #A7A3AE | |

**Dark "theatre"** (3D Studio, AR, scan, Copilot, Founder accents)

| Token | Hex |
|---|---|
| d0 | #0A0B0F |
| d1 | #101117 |
| d2 | #161821 |
| d3 | #1E2130 |
| line | #262938 |
| text | #ECE9F3 |
| muted | #9C99AA |
| muted-2 | #6C6979 |

**Mother-of-pearl gradients** (brand accents and highlight buttons)
- Soft: 118°, #F6C9D6 → #DCCDF7 → #BDE9DF.
- Strong: #F2B9CA → #C9B8F5 → #A7E0D3.

**Semantic**

| Meaning | Colour | Background |
|---|---|---|
| ok (jade) | #1F9B84 | #E2F3EE |
| warning (amber) | #C98A22 | #FAF0DC |
| danger (signal) | #D9444E | #FBE7E8 |

**Clinical**

| Product | Colour | Background |
|---|---|---|
| toxin | #7F6BE6 | #EEEAFD |
| filler | #2FAE98 | #E0F4F0 |

**Anatomy legend**

| Layer | Hex |
|---|---|
| artery | #E0414C |
| vein | #3F6FF0 |
| nerve | #E8B730 |
| muscle | #C65A5C |
| fat | #EFB25E |
| SMAS / ligaments | #C9C0EA |
| bone | #E9DFCD |

## Type
- Titles: **Cardo**, a serif. Italic marks the emphasis words, as in "Bom dia, *Dra. Marina*" and "Altera *Facies*".
- Interface: **Inter** with features cv11 and ss01. Numbers and KPIs: **Inter Display**.
- All fonts are self-hosted.

## Shape, depth, icons
- Radius: windows 18, cards 14, inputs and buttons 12, pills fully rounded.
- Shadows are soft and warm: `0 1px 2px rgba(30,20,10,.06), 0 18px 50px rgba(40,28,18,.14)`.
- Icons: Phosphor, Light weight.

## Logo
- `docs/design/brand/logo.svg`: two facing profiles forming a vase, the left in ink and the right in the pearl gradient.
- `logo-dark.svg` is the version for dark surfaces.
- Wordmark: the brand name from the brand config, in Cardo with the second word in italic.

## Components (as drawn in the mockups)
- **Buttons:** primary (ink), ghost, nacre (pearl gradient), small.
- **Pills:** ok, warn, err, toxin, filler, ink, line.
- **Containers:** cards, pill tabs, tables with keyset paging, metric rows with bars, KPI tiles with sparklines, timelines.
- **Controls:** toggles, layer rows with opacity sliders, segmented controls, themed selects and date pickers (never a plain white dropdown on a dark theme).
- **Chat:** bubbles (in, out, and automatic AI with its label), quick-reply chips.
- **Phone:** bottom tab bar.
- **AR and 3D:** dark glass panels; callout labels with leader lines; the watermark "simulação ilustrativa".
- **States:** empty states, skeleton loaders, the "Em breve" state, toasts.

## Mobile PWA (never forget)
- **Installable on every phone:** a manifest with icons from the logo, theme colours porcelain and theatre, standalone display, and safe-area insets respected.
- **Push notifications:**
  - Opt-in only from a clear "Ativar notificações neste celular" action, followed by an immediate test notification.
  - One subscription per device, listed with "remover este aparelho".
  - Preferences per category, with quiet hours.
  - Every notification opens the exact place it refers to.
- **iPhone:** iOS sends push only to installed web apps. When the PWA runs in Safari, show the short install guide (Compartilhar → Adicionar à Tela de Início) before offering push.
- **Offline-ready:** today's agenda, the open patient record, Emergency Assist protocols and the outbox of pending actions work offline and sync when back online. The offline state is always visible.
- **Performance budgets on a mid-range Android over 4G:**
  - LCP under 1.8 s
  - INP under 200 ms
  - CLS under 0.05
  - first-load JavaScript per route under 170 KB gzipped
  - images in AVIF/WebP at the size shown
- **Phone layout:**
  - bottom tab bar, as on screens 11–13
  - touch targets of at least 44 px
  - no hover-only interactions
  - sheets that slide up for every overlay, keeping the "closing returns you exactly where you were" rule

## Interaction rules
- Every click opens over the page you are on (a sheet or modal with its own URL). Closing returns you exactly where you were.
- A save inside an overlay closes it and shows "Alterações salvas". Pages that keep you there show the confirmation and stay.
- Anything that points somewhere goes straight to the exact page, section or field.
- "Em breve" appears only where the engine is not built yet.
- A loading indicator appears only when something really takes time, never on every navigation.
- Pages adapt to their content: empty widgets stay small and grow as they fill. Never huge empty boxes, never cramped text on one side.
- Every page uses the whole screen well on desktop, tablet and phone.
