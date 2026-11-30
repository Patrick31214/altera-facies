# Third-party components, fonts and assets used by `@af/ui`

Every item below allows commercial use. Versions are the ones pinned in `package.json`.

## Runtime (shipped to users)

| Package / asset                                                  | Version       | Licence                                                              | Use                                                            |
| ---------------------------------------------------------------- | ------------- | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| `@radix-ui/react-dialog`                                         | 1.3.1         | MIT                                                                  | Sheet, Modal, mobile navigation drawer                         |
| `@radix-ui/react-select`                                         | 2.4.1         | MIT                                                                  | Select                                                         |
| `@radix-ui/react-popover`                                        | 1.3.1         | MIT                                                                  | DatePicker popover                                             |
| `@radix-ui/react-switch`                                         | 1.4.1         | MIT                                                                  | Toggle, ToggleRow, LayerRow                                    |
| `@radix-ui/react-tabs`                                           | 1.2.1         | MIT                                                                  | PillTabs                                                       |
| `@radix-ui/react-toast`                                          | 1.3.1         | MIT                                                                  | Toast system                                                   |
| `@radix-ui/react-dropdown-menu`                                  | 2.2.1         | MIT                                                                  | DropdownMenu                                                   |
| `@radix-ui/react-slider`                                         | 1.6.1         | MIT                                                                  | Slider, LayerRow opacity                                       |
| `@radix-ui/react-tooltip`                                        | 1.4.1         | MIT                                                                  | Tooltip, EstimatedBadge                                        |
| `@radix-ui/react-checkbox`                                       | 1.4.1         | MIT                                                                  | Checkbox                                                       |
| `@radix-ui/react-radio-group`                                    | 1.5.1         | MIT                                                                  | RadioCardGroup                                                 |
| `@radix-ui/react-toggle-group`                                   | 1.2.1         | MIT                                                                  | SegmentedControl                                               |
| `@radix-ui/react-avatar`                                         | 1.3.1         | MIT                                                                  | Avatar                                                         |
| `@radix-ui/react-progress`                                       | 1.2.1         | MIT                                                                  | ProgressBar, SpendBar                                          |
| `@radix-ui/react-collapsible`, `@radix-ui/react-visually-hidden` | 1.2.1, 1.2.13 | MIT                                                                  | Declared dependencies (not used by the current components)     |
| `@phosphor-icons/react`                                          | 2.1.10        | MIT                                                                  | Every icon (Light weight)                                      |
| `@fontsource/cardo` (Cardo font by David J. Perry)               | 5.3.0         | Font: SIL OFL-1.1; Fontsource packaging: MIT                         | Titles and wordmark (400, 400 italic, 700)                     |
| `@fontsource-variable/inter` (Inter by Rasmus Andersson)         | 5.3.0         | Font: SIL OFL-1.1; Fontsource packaging: MIT                         | Interface text and "Inter Display" figures (optical-size axis) |
| `react`, `react-dom` (peer)                                      | 19.3.1        | MIT                                                                  | Rendering                                                      |
| `src/assets/logo.svg`, `src/assets/logo-dark.svg`                | —             | Proprietary (project brand assets, copied from `docs/design/brand/`) | Logo                                                           |

## Development and test only (not shipped)

| Package                                           | Version                 | Licence                              |
| ------------------------------------------------- | ----------------------- | ------------------------------------ |
| `axe-core`                                        | 4.14.1                  | MPL-2.0 (used unmodified, test only) |
| `@testing-library/react`                          | 16.3.3                  | MIT                                  |
| `@testing-library/jest-dom`                       | 8.0.0                   | MIT                                  |
| `@testing-library/user-event`                     | 14.6.13                 | MIT                                  |
| `vitest`                                          | 5.1.2                   | MIT                                  |
| `jsdom`                                           | 31.0.1                  | MIT                                  |
| `@vitejs/plugin-react`                            | 6.3.0                   | MIT                                  |
| `typescript`                                      | 6.0.3                   | Apache-2.0                           |
| `@types/react`, `@types/react-dom`, `@types/node` | 19.3.3, 19.3.0, 22.20.7 | MIT                                  |

No third-party models, datasets, images or photos are used by this package.
