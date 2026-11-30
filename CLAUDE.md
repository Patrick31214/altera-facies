# Altera Facies — rules for every Claude Code session

Altera Facies (working name; the product name lives in ONE brand config value and must stay swappable) is a premium platform for facial-aesthetics (HOF) clinics, launching in Brazil and built for the whole world (every country ready to switch on): clinic management, the patient's face in 3D with the full facial anatomy (from photos or an iPhone TrueDepth scan), Face AI, Beauty Plans, WhatsApp with AI assistance, the patient portal, and the business network (partners, agents, affiliates, workers, support). The owner is Patrick, the Founder.

Before writing any code, read:
- `docs/brief/README.md` — product, architecture, repository ownership, build plan, quality bar
- `docs/brief/design.md` — the "Nacre" design system and interaction rules
- `docs/brief/contracts.md` — formats shared between builds (API conventions, scan package, layers)
- the approved mockups in `docs/design/` (screens numbered 1–19) — build what they show

## The laws (non-negotiable)
1. Best in the world: the fastest and most reliable, built to run for years with millions of records. No shortcuts, no placeholder logic, no TODO stubs, no fake data in product code (development seeds are fine).
2. Everything in scope gets built. Never reduce scope or turn a feature into "later" on your own.
3. Nothing is ever hard-deleted. Every record uses soft delete (`deleted_at`, `deleted_by`, `deletion_reason`) and can be restored. Only security secrets (tokens, keys, replaced password hashes) are truly deleted.
4. Every single thing is permission-gated, extremely granular, default deny. The server enforces; the UI only hides.
5. The Founder is not a role: above everything by code, unique and permanent. Nobody can remove, demote, lock out or weaken the Founder.
6. Whoever creates an account or grants access can only grant permissions they hold themselves, within scopes they hold.
7. 2FA is forced on every staff and platform account (TOTP and passkeys, with recovery codes). Patients get a simple, secure sign-in.
8. The AI never takes decisions. It reads, explains and proposes; the backend validates and executes only what a permitted human confirmed (or a rule a human configured).
9. The whole system is reachable by the AI: every capability is an action in the action registry, with schemas and permissions.
10. Nobody is ever left unanswered: every real inbound message is answered by the AI or surfaced to a named human, with escalation.
11. Every click opens over the page you are on (sheet or modal with its own URL); closing returns you exactly where you were (scroll, filters, tab).
12. Saving is always visibly confirmed: a save inside an overlay closes it and shows "Alterações salvas"; pages that keep you there show the confirmation and stay.
13. Anything that points somewhere (buttons, notifications, lists of things to fix) goes straight to the exact page, section or field.
14. "Em breve" (coming soon) appears only where the engine is not built yet — never for something that is built but has no data.
15. Nothing that spends money starts by itself (AI calls, messages, 3D processing). Every cost is metered, visible and stoppable by the Founder, with limits.
16. Everything is audited: who did what, when, from where, with before/after values.
17. Health data is sensitive personal data under LGPD: encrypted at rest (field-level for identifiers and clinical content), least privilege, consent recorded, export and correction supported.
18. Simulations are always labelled "simulação ilustrativa"; anatomy projections are labelled as estimated and educational.
19. Interface text in Brazilian Portuguese (pt-BR) from message catalogs, ready for en and es. Code, comments and docs in English.
20. The mobile version is a very efficient PWA — never forget it: installable, with push notifications and everything, offline-ready, and fast on mid-range phones. Every screen is built mobile-first for it (see "Mobile PWA" in docs/brief/design.md). The native iPhone/iPad app exists only for what a browser cannot do: the precise TrueDepth scan and the ARKit mirror.

## Working rules for every session
- Never ask questions through the question/selection widget. If you hit a real design fork, do not pick for that part: write the fork into your final report and keep building everything else.
- Work only inside the folders your prompt assigns. Never modify `CLAUDE.md`, `docs/brief/**` or `docs/design/**`; propose changes in your report instead.
- Work on the branch your prompt names (`claude/af-…`). Commit in logical steps with clear messages and push the branch. Never push to `main`, never open a pull request, never merge. Patrick's review chat checks and merges.
- Use only components, models, fonts, data and assets whose licences allow commercial use. List every third-party model, dataset and asset with its licence in a `THIRD_PARTY.md` in your area.
- Secrets never go into git: use `.env.example` files with placeholders.
- Run the full test suite before finishing and fix every failure. Never skip or weaken tests to get green.

## Final report (end every build with exactly this)
1. Branch name and last commit hash.
2. The prompt's checklist, item by item: ✅ done / ❌ not done, with the reason.
3. Tests: the commands you ran and their results (passed / failed counts).
4. Design forks and open questions, if any.
5. What Patrick must do (exact steps), or "nothing".
6. Time taken.
