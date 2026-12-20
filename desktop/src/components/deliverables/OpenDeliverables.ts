import { createContext } from 'react';

export const OpenDeliverables = createContext<((runId: string) => void) | undefined>(undefined);
