'use client';

import { createContext, useContext } from 'react';

/** The id/aria wiring a Field gives the control inside it (kept apart so controls don't load Field). */
export interface FieldContextValue {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
  labelId: string;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

/** The id/aria wiring of the enclosing Field (null outside a Field). */
export function useField(): FieldContextValue | null {
  return useContext(FieldContext);
}
