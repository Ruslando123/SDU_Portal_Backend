'use client';
import type { Notice } from '@/lib/usePending';
import type { Pending } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

export default function Banner({ notice, pending, busy, onRetry, onDiscard, onDismiss }: {
  notice: Notice; pending: Pending | null; busy: boolean; onRetry: () => void; onDiscard: () => void; onDismiss: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {notice && (
        <div className={`notice ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <button className="link" onClick={onDismiss} aria-label={t('common.dismiss')}>×</button>
        </div>
      )}
      {pending && (
        <div className="notice info">
          <span>{t(pending.kind === 'enroll' ? 'pending.enroll' : 'pending.withdraw')}</span>
          <span className="row">
            <button onClick={onRetry} disabled={busy}>{t('common.retry')}</button>
            <button className="link" onClick={onDiscard} disabled={busy} title={t('pending.discardHint')}>{t('common.discard')}</button>
          </span>
        </div>
      )}
    </>
  );
}
