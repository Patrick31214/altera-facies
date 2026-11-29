# 0011 — Object storage on the test server

- Status: accepted (revisit before production)
- Date: 2026-11-29

## Context
The brief asks for MinIO on the test server. Upstream MinIO stopped publishing community container
images in October 2025 and later marked the community edition as no longer maintained.

## Decision
Keep MinIO on the test server through Chainguard's free, maintained rebuild of the unmodified server
(`cgr.dev/chainguard/minio`), run as a separate service (AGPL-3.0 unmodified). The application talks
only S3, so production can use a managed S3-compatible service in Brazil without code changes.

## Consequences
The test server works today; the production storage choice is open (see the build report).
