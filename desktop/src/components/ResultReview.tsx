import { tr } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import type { HubClient } from '../shared/client';
import type { HistoricalRunDetail } from '../shared/types';
import { Panel } from './deliverables/Panel';
import { DeliveryReport } from './DeliveryReport';
import { WorkReply } from './briefs/Brief';

export function ResultReview(props: ReviewProps) {
  return <Review key={JSON.stringify([props.dir,props.id])} {...props}/>;
}

type ReviewProps = {
  client: HubClient;
  dir: string;
  id: string;
  close: () => void;
  changed: () => void;
};

function Review({
  client,
  dir,
  id,
  close,
  changed,
}: ReviewProps) {
  const [detail, set] = useState<HistoricalRunDetail>();
  const [error, fail] = useState('');
  useEffect(() => {
    let disposed = false;
    client.getRunDetail(id).then(
      (d) => {
        if (disposed) return;
        if (!d || d.meta.cwd !== dir || d.meta.runId !== id || !d.result?.delivery)
          fail(tr("交付记录缺失或已变化，请刷新。"));
        else set(d);
      },
      () => {
        if (!disposed) fail(tr("暂时无法读取这次交付。"));
      },
    );
    return () => {
      disposed = true;
    };
  }, [client, dir, id]);
  return (
    <Panel wide title={tr("验收与改动")} close={close}>
      <div className="min-h-0 overflow-auto space-y-4">
        {error ? (
          <p role="alert" className="text-err">
            {error}
          </p>
        ) : detail?.result?.delivery ? (
          <>
            <h3 className="font-semibold break-words">{detail.meta.goal}</h3>
            <DeliveryReport runId={id} delivery={detail.result.delivery} onChanged={changed} />
            {detail.review && <WorkReply text={detail.review} />}
          </>
        ) : (
          <p role="status">{tr("正在读取验收记录…")}</p>
        )}
      </div>
    </Panel>
  );
}
