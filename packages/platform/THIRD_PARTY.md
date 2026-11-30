# Third-party components of the platform layer (Build 2)

Libraries are listed with their licences in the generated root `THIRD_PARTY.md`. Services used as
separate processes (never linked into our code):

| Component | Use | Licence | Commercial use |
|---|---|---|---|
| ClamAV (`clamav/clamav` image) | malware scanning of uploads (clamd over TCP) | GPL-2.0 (separate service) | yes |
| MinIO (`cgr.dev/chainguard/minio` on the test server, `bitnamilegacy/minio` in CI) | S3-compatible object storage | AGPL-3.0, unmodified, separate service | yes |
| Anthropic API (Claude) | the AI engine | commercial API terms | yes |
