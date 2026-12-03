# Third-party components — documents and e-signature (Build 2)

Libraries and assets used to render PDF/A-2b documents and to add PAdES signatures. All allow
commercial use. The runtime libraries also appear in the repository's generated `THIRD_PARTY.md`
(`pnpm third-party`).

| Component | Licence | Use |
|---|---|---|
| pdf-lib 1.17.1 | MIT | Building the PDF (pages, text, XMP metadata stream, output intent, incremental updates) |
| @pdf-lib/fontkit 1.1.1 | MIT | Embedding and subsetting the fonts (PDF/A requires every font embedded) |
| @signpdf/signpdf 4.1.0 and @signpdf/utils 4.1.0 | MIT | Locating the signature placeholder and the ByteRange of a PAdES signature (the CMS is produced by this module) |
| node-forge 1.4.4 | BSD-3-Clause (dual-licensed BSD-3-Clause / GPL-2.0; used under BSD-3-Clause) | Reading the platform seal PKCS#12 and its certificate chain |
| Inter (via @fontsource/inter 5.3.0) | SIL Open Font License 1.1 | Body text of the documents (embedded subsets) |
| Cardo (via @fontsource/cardo 5.3.0) | SIL Open Font License 1.1 | Titles of the documents (embedded subsets) |

Assets made here (no third-party file):

| Asset | Source |
|---|---|
| sRGB ICC profile (`icc.ts`) | Generated in code from the IEC 61966-2-1 definition (primaries, D50 adaptation, transfer curve) |
| Built-in document templates (`templates.ts`) | Written for the platform; clinics adapt them and remain responsible for their final legal review |

No model or dataset is used by this module.
