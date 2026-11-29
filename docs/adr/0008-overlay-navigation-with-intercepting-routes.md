# 0008 — Overlay navigation with intercepting routes

- Status: accepted
- Date: 2026-11-29

## Decision
Every detail/edit/create view is a URL rendered in an `@modal` parallel-route slot through an
intercepting route when opened from inside the app (the page underneath stays mounted, so closing
with `router.back()` returns to the same scroll position, filters and tab, which live in the URL),
and as the parent page with the overlay over it when opened directly. Overlays close themselves when
the URL is no longer theirs. Saving inside an overlay closes it with "Alterações salvas" and
refreshes the page underneath after the navigation.

## Consequences
Every overlay is linkable and shareable; browser Back closes it. Each overlay has two small route
files (intercepted and direct) sharing one content component.
