import type { MessageKey, Messages, TFunction } from './index';

/** A translator over one catalog (the client uses the catalog the server sent). */
export function messagesTranslator(messages: Messages): TFunction {
  return (key: MessageKey, params = {}) =>
    (messages[key] ?? key).replace(/\{(\w+)\}/g, (m, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m,
    );
}
