import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Services } from '../actions/types';
import { maskText } from '../ai/minimise';
import { AppError } from '../errors';
import { bindSupportReplySuggester, supportReplySuggester, type ReplySuggester, type ReplySuggestionRequest } from './suggester';

/**
 * The support reply suggester on the platform AI engine (Build 2's hand-off "platform": Claude
 * through `services.ai`). It only drafts a reply: the support action stores it as a suggestion
 * that a person sends, edits or discards (law 8). The action checks the kill switch and limits
 * before calling it and meters the returned token usage under the platform AI meters (law 15).
 * Identifiers in the conversation (CPF, e-mail, phone, postal code) are masked before the model
 * sees them (law 17).
 */

const TOOL = 'propose_reply';
const zProposal = z.object({ body: z.string().trim().min(1).max(8000), articleId: z.string().nullable().optional() });

const SYSTEM = [
  'You draft replies for the support team of a facial-aesthetics clinic platform. A support agent reviews every draft and decides whether to send it; you never send anything and never promise actions the team has not taken.',
  'Base the answer on the help-center articles provided when one applies, and cite none that does not. Never invent prices, dates, features or account details. If the articles do not answer the question, draft a short reply that acknowledges the request and says the team is checking.',
  'Write in the language requested, warm and brief (at most a few short paragraphs), addressing the customer directly. Internal notes are context for you only: never quote or reveal them.',
  `Always answer by calling the ${TOOL} tool exactly once.`,
].join('\n');

const LANGUAGE: Record<ReplySuggestionRequest['locale'], string> = { 'pt-BR': 'Brazilian Portuguese', en: 'English', es: 'Spanish' };

function promptFor(req: ReplySuggestionRequest): string {
  const conversation = req.messages
    .map((m) => `<message author="${m.author}"${m.internal ? ' internal="true"' : ''}>\n${maskText(m.body).slice(0, 4000)}\n</message>`)
    .join('\n');
  const articles = req.articles
    .map((a) => `<article id="${a.id}" ref="${a.ref}">\n<title>${a.title}</title>\n<summary>${a.summary}</summary>\n${a.body.slice(0, 6000)}\n</article>`)
    .join('\n');
  return [
    `<language>${LANGUAGE[req.locale]}</language>`,
    `<ticket number="${req.ticketNumber}">\n<subject>${maskText(req.subject)}</subject>\n${conversation}\n</ticket>`,
    `<articles>\n${articles || '(none)'}\n</articles>`,
    'Draft the next reply from the support team.',
  ].join('\n\n');
}

export const platformReplySuggester: ReplySuggester = async (req, services: Services) => {
  if (!services.ai.configured) throw new AppError('ai_unavailable', { details: { reason: 'not_configured' } });
  const tool: Anthropic.Tool = {
    name: TOOL,
    description: 'Returns the drafted reply for the support agent to review.',
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'The reply text, ready to send.' },
        articleId: { type: ['string', 'null'], description: 'The id of the help-center article the reply is based on, or null.' },
      },
      required: ['body'],
    },
    cache_control: { type: 'ephemeral' },
  };
  const response = await services.ai.create({
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    tools: [tool],
    messages: [{ role: 'user', content: promptFor(req) }],
    maxTokens: 4000,
    effort: 'low',
  });
  const use = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === TOOL);
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  const parsed = use ? zProposal.safeParse(use.input) : zProposal.safeParse({ body: text, articleId: null });
  if (!parsed.success) throw new AppError('ai_refused', { details: { reason: 'no_reply' } });
  const articleId = parsed.data.articleId && req.articles.some((a) => a.id === parsed.data.articleId) ? parsed.data.articleId : null;
  return { body: parsed.data.body, articleId, model: response.model, usage: response.usage };
};

/** Bound at start-up unless something else (e.g. a test) is already bound. */
if (!supportReplySuggester()) bindSupportReplySuggester(platformReplySuggester);
