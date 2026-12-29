import type { AgentQuota } from '../src/shared/types.js';

// Subscription windows aren't part of the supported native task report.
// Never borrow a Claude login to poll a private endpoint. Task metering is
// independent and still records the CLI's usage for the user's actual turns.
export function claudeQuotaStatus(): AgentQuota {
  return { id: 'claude', supported: false, available: false, buckets: [], note: '请在 Claude Code 中查看订阅额度' };
}
