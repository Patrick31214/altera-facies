// @af/ui — the "Nacre" design system. Import the styles once in the root layout: `import '@af/ui/styles.css'`.

// Provider, theme, text
export { NacreProvider, type NacreProviderProps } from './provider/NacreProvider';
export { Theme, type ThemeProps } from './provider/Theme';
export {
  useUiText,
  useTheme,
  useUiContext,
  type UiText,
  type LinkComponent,
  type LinkComponentProps,
} from './provider/context';
export {
  uiCatalogs,
  defaultLocale,
  resolveUiLocale,
  formatMessage,
  mergeMessages,
  loadUiCatalog,
  type UiMessages,
  type UiLocale,
  type DeepPartial,
} from './i18n';

// Tokens and helpers
export * from './tokens';
export { contrastRatio, relativeLuminance, parseHex } from './lib/contrast';
export {
  formatMoney,
  parseMoneyToCents,
  centsFromDigits,
  currencyDigits,
  formatNumber,
  parseLocaleNumber,
} from './lib/format';
export {
  parseIsoDate,
  toIsoDate,
  isValidIsoDate,
  formatDateNumeric,
  parseDateNumeric,
  type IsoDate,
  type DateParts,
} from './lib/date';
export { cx } from './lib/cx';

// Icons and typography
export { Icon, type IconProps, type PhosphorIcon } from './components/Icon';
export {
  Title,
  Emph,
  Eyebrow,
  Figure,
  Kbd,
  Divider,
  type TitleProps,
  type DividerProps,
} from './components/Typography';

// Brand
export { Logo, Wordmark, type LogoProps, type WordmarkProps } from './components/Brand';

// Actions
export {
  Button,
  IconButton,
  type ButtonProps,
  type ButtonVariant,
  type ButtonSize,
  type IconButtonProps,
} from './components/Button';
export { DropdownMenu, type DropdownMenuProps, type DropdownMenuEntry } from './components/DropdownMenu';
export { Tooltip, type TooltipProps } from './components/Tooltip';

// Containers and data
export { Pill, type PillProps, type PillTone } from './components/Pill';
export { Card, type CardProps } from './components/Card';
export {
  PillTabs,
  PillTabsPanel,
  type PillTabsProps,
  type PillTabItem,
  type PillTabsPanelProps,
} from './components/Tabs';
export { DataTable, type DataTableProps, type DataTableColumn } from './components/DataTable';
export {
  MetricRow,
  KpiTile,
  Sparkline,
  ProgressBar,
  SpendBar,
  type MetricRowProps,
  type KpiTileProps,
  type SparklineProps,
  type ProgressBarProps,
  type SpendBarProps,
  type MetricTone,
} from './components/Metrics';
export { AreaChart, type AreaChartProps, type AreaChartPoint } from './components/AreaChart';
export { Timeline, type TimelineProps, type TimelineItem } from './components/Timeline';
export { Avatar, initialsOf, type AvatarProps } from './components/Avatar';

// Form controls
export {
  Field,
  useField,
  TextInput,
  Textarea,
  type FieldProps,
  type TextInputProps,
  type TextareaProps,
} from './components/Field';
export { PasswordInput, type PasswordInputProps } from './components/PasswordInput';
export { NumberInput, type NumberInputProps } from './components/NumberInput';
export { MoneyInput, type MoneyInputProps } from './components/MoneyInput';
export { Checkbox, type CheckboxProps } from './components/Checkbox';
export { RadioCardGroup, type RadioCardGroupProps, type RadioCardOption } from './components/RadioCard';
export { Toggle, ToggleRow, ToggleGrid, type ToggleProps, type ToggleRowProps } from './components/Toggle';
export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentedOption,
} from './components/SegmentedControl';
export { Select, type SelectProps, type SelectOption, type SelectGroup } from './components/Select';
export { DatePicker, type DatePickerProps } from './components/DatePicker';
export { Calendar, type CalendarProps } from './components/Calendar';
export { Slider, type SliderProps } from './components/Slider';
export { SearchField, type SearchFieldProps } from './components/SearchField';

// 3D, AR and clinical
export { LayerRow, type LayerRowProps } from './components/LayerRow';
export { GlassPanel, type GlassPanelProps } from './components/GlassPanel';
export { CalloutLayer, type CalloutLayerProps, type CalloutSpec } from './components/Callout';
export {
  SimulationWatermark,
  EstimatedBadge,
  type SimulationWatermarkProps,
  type EstimatedBadgeProps,
} from './components/Clinical';

// Chat and phone
export {
  ChatBubble,
  QuickReplyChips,
  type ChatBubbleProps,
  type ChatDirection,
  type QuickReplyChipsProps,
  type QuickReplyOption,
} from './components/Chat';
export { BottomTabBar, type BottomTabBarProps, type BottomTab } from './components/BottomTabBar';

// States and feedback
export {
  EmptyState,
  Skeleton,
  SkeletonText,
  ComingSoon,
  Spinner,
  type EmptyStateProps,
  type SkeletonProps,
  type SkeletonTextProps,
  type ComingSoonProps,
  type SpinnerProps,
} from './components/States';
export {
  ToastProvider,
  useToast,
  type ToastApi,
  type ToastOptions,
  type ToastAction,
  type ToastTone,
} from './components/Toast';
export { Sheet, Modal, type SheetProps, type ModalProps } from './components/Overlay';

// App shell
export {
  AppShell,
  SideNav,
  SideNavSection,
  SideNavItem,
  TopBar,
  useAppShell,
  type AppShellProps,
  type SideNavProps,
  type SideNavSectionProps,
  type SideNavItemProps,
  type TopBarProps,
} from './components/AppShell';
export { CopilotBar, type CopilotBarProps } from './components/CopilotBar';
