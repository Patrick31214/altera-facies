import './messages';

export * from './sla';
export * from './suggester';
export * from './kb';
export {
  createTicketFromChannel,
  scanSupport,
  supportConfig,
  DEFAULT_SUPPORT_CONFIG,
  type NewTicketInput,
  type SupportConfig,
  type DiagnosticCode,
} from './service';
