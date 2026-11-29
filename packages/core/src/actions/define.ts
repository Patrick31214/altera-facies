import type { z } from 'zod';
import type { ActionDefinition } from './types';

/** Identity helper that keeps the input/output types of an action definition. */
export function defineAction<I extends z.ZodObject, O extends z.ZodType>(
  def: ActionDefinition<I, O>,
): ActionDefinition<I, O> {
  return def;
}
