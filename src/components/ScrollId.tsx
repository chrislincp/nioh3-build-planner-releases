import { Button } from '@chrislincp/air-ui';
import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { copyText } from '../clipboard';

export function ScrollId({ id }: { id: number }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (status === 'idle') return;
    const timer = window.setTimeout(() => setStatus('idle'), 2200);
    return () => window.clearTimeout(timer);
  }, [status]);

  const label = status === 'copied' ? '绘卷 ID 已复制' : '复制绘卷 ID';
  return (
    <span className="scroll-id">
      绘卷 ID <span>{id}</span>
      <Button
        size="xs"
        variant="ghost"
        iconOnly
        title={label}
        aria-label={label}
        onClick={async event => {
          const ok = await copyText(String(id), event.currentTarget.closest('dialog'));
          setStatus(ok ? 'copied' : 'failed');
        }}
      >
        {status === 'copied' ? <Check size={14} /> : <Copy size={14} />}
      </Button>
      {status === 'failed' && <span role="alert">请手动复制</span>}
    </span>
  );
}
