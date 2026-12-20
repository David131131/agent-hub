import type {
  LocalModelInfo,
  LocalModelRef,
  LocalProviderId,
  LocalServiceConfig,
  LocalServiceStatus,
} from '../../../src/core/localModels/types.js';

export type * from '../../../src/core/localModels/types.js';

export interface LocalServiceViewState {
  service: LocalServiceConfig;
  status?: LocalServiceStatus;
  models: LocalModelInfo[];
  /** Per-service selection takes precedence over the legacy panel-wide selection. */
  selectedModelId?: string;
  busy?: 'detect' | 'refresh' | 'test';
  testingModelId?: string;
  feedback?: { ok: boolean; message: string };
}

export interface LocalModelsPanelProps {
  services: LocalServiceViewState[];
  selected?: LocalModelRef;
  onPortChange: (provider: LocalProviderId, port: number) => void;
  onDetect: (provider: LocalProviderId) => void;
  onRefresh: (provider: LocalProviderId) => void;
  onSelect: (model: LocalModelRef) => void;
  onTestModel: (model: LocalModelRef) => void;
  onCancelTest?: (provider: LocalProviderId) => void;
}
