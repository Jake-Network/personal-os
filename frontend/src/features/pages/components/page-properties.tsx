'use client';

import { type ReactNode, useState } from 'react';

import { CalendarDays, ChevronDown, CircleDot, Flag, Gavel, Hash, Layers, MessageSquareShare, Rocket, Send, Tags, X } from 'lucide-react';

import { useListCareerRecords } from '@/api-client/generated/career/career';
import { useListDecisions } from '@/api-client/generated/memory/memory';
import { useListGoals, useListJobApplications } from '@/api-client/generated/personal-data/personal-data';
import { type Category, type PageDetail } from '@/api-client/model';
import { ChipGroup } from '@/components/toggle-group';
import { Switch } from '@/components/ui/switch';
import { ALL_CATEGORIES, CATEGORY_LABEL } from '@/lib/labels';
import { cn } from '@/lib/utils';

import { KIND_LABEL, KINDS, STATUS_LABEL, STATUSES } from '../api';
import { type PageFields } from '../hooks/save-queue';

const field =
  'h-8 w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 text-ui hover:bg-muted focus:border-input focus:bg-background focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent';

function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className='flex min-h-8 items-center gap-2'>
      <div className='flex w-32 shrink-0 items-center gap-1.5 text-ui text-muted-foreground [&_svg]:size-3.5'>
        {icon}
        {label}
      </div>
      <div className='min-w-0 flex-1'>{children}</div>
    </div>
  );
}

function RecordSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: number | null | undefined;
  options: { id: number; label: string }[] | undefined;
  onChange: (id: number | null) => void;
  disabled?: boolean;
}) {
  return (
    <select
      aria-label={label}
      className={cn(field, !value && 'text-faint')}
      value={value ?? ''}
      disabled={disabled}
      onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value=''>비어 있음</option>
      {(options ?? []).map(o => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TagEditor({ tags, onChange, disabled }: { tags: string[]; onChange: (tags: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const tag = draft.trim().slice(0, 40);
    if (tag && !tags.includes(tag) && tags.length < 20) onChange([...tags, tag]);
    setDraft('');
  };
  return (
    <div className='flex min-h-8 flex-wrap items-center gap-1 rounded-md px-1 hover:bg-muted'>
      {tags.map(tag => (
        <span key={tag} className='inline-flex h-6 items-center gap-0.5 rounded bg-accent px-1.5 text-xs text-accent-foreground'>
          {tag}
          {!disabled && (
            <button
              type='button'
              aria-label={`${tag} 태그 빼기`}
              onClick={() => onChange(tags.filter(t => t !== tag))}
              className='rounded hover:bg-foreground/10'>
              <X className='size-3' aria-hidden />
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            } else if (e.key === 'Backspace' && !draft && tags.length) onChange(tags.slice(0, -1));
          }}
          onBlur={add}
          placeholder={tags.length ? '' : '태그 추가'}
          aria-label='태그 추가'
          className='h-7 min-w-24 flex-1 bg-transparent px-1 text-ui placeholder:text-faint focus-visible:outline-none'
        />
      )}
    </div>
  );
}

const INDEX_LABEL: Record<string, string> = {
  pending: '상담 검색에 반영하는 중',
  processing: '상담 검색에 반영하는 중',
  ready: '상담 검색에 반영됨',
  text_only: '단어로만 검색됨 (임베딩 서버를 쓸 수 없음)',
  failed: '상담 검색에 반영하지 못함',
};

/**
 * Advisor sharing (D5): off by default. A shared page is still sent only when a question turns note search on; its
 * topics decide which topic exclusions keep it out, and a page without topics is held back while any applies.
 */
function SharingRows({ page, onChange, disabled }: { page: PageDetail; onChange: (fields: PageFields) => void; disabled?: boolean }) {
  const topics = (page.categories ?? []) as Category[];
  return (
    <>
      <Row icon={<MessageSquareShare />} label='상담 공유'>
        <div className='flex min-h-8 flex-wrap items-center gap-2 px-2'>
          <Switch
            aria-label='상담에 공유'
            checked={page.sharing_enabled}
            disabled={disabled}
            onCheckedChange={sharing_enabled => onChange({ sharing_enabled })}
          />
          <span className='text-xs text-muted-foreground'>
            {page.sharing_enabled ? '노트 검색을 켠 질문에서만 근거로 씁니다' : '상담 모델에 보내지 않습니다'}
          </span>
          {page.sharing_enabled && INDEX_LABEL[page.index_status] && (
            <span className={cn('text-xs', page.index_status === 'failed' ? 'text-destructive' : 'text-faint')}>· {INDEX_LABEL[page.index_status]}</span>
          )}
        </div>
      </Row>
      {page.sharing_enabled && (
        <Row icon={<Tags />} label='주제'>
          <div className='flex flex-col gap-1 px-1 py-1'>
            <ChipGroup
              label='주제'
              value={topics}
              onChange={categories => !disabled && onChange({ categories })}
              options={ALL_CATEGORIES.map(category => ({ value: category, label: CATEGORY_LABEL[category] }))}
            />
            {topics.length === 0 && (
              <span className='text-xs text-warning'>주제가 없으면 주제를 제외한 질문에는 보내지 않습니다.</span>
            )}
          </div>
        </Row>
      )}
    </>
  );
}

/** Notion-style property rows: fixed page properties (design D3). Each change saves right away. */
export function PageProperties({ page, onChange, disabled }: { page: PageDetail; onChange: (fields: PageFields) => void; disabled?: boolean }) {
  const hasLinks = !!(page.goal_id || page.project_id || page.application_id || page.decision_id);
  const [open, setOpen] = useState(
    page.kind !== 'note' || !!page.status || page.tags.length > 0 || !!page.record_date || hasLinks || page.sharing_enabled,
  );
  const goals = useListGoals({ query: { enabled: open } });
  const applications = useListJobApplications({ query: { enabled: open } });
  const projects = useListCareerRecords({ kind: 'project' }, { query: { enabled: open } });
  const decisions = useListDecisions({ query: { enabled: open } });
  const journal = page.kind === 'journal';
  const [showAll, setShowAll] = useState(false);
  const filled = {
    record_date: !!page.record_date,
    status: !!page.status,
    tags: page.tags.length > 0,
    goal_id: !!page.goal_id,
    project_id: !!page.project_id,
    application_id: !!page.application_id,
    decision_id: !!page.decision_id,
  };
  const shown = (key: keyof typeof filled) => showAll || filled[key];
  const hidden = Object.values(filled).filter(v => !v).length;

  if (!open) {
    return (
      <button
        type='button'
        onClick={() => setOpen(true)}
        className='mb-2 inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-ui text-faint hover:bg-muted hover:text-muted-foreground'>
        <Layers className='size-3.5' aria-hidden />
        속성 추가
      </button>
    );
  }

  return (
    <div className='mb-3 flex flex-col gap-0.5 border-b pb-3'>
      <Row icon={<CircleDot />} label='종류'>
        <select
          aria-label='종류'
          className={field}
          value={page.kind}
          disabled={disabled || journal}
          onChange={e => onChange({ kind: e.target.value as PageFields['kind'] })}>
          {KINDS.filter(k => journal || k !== 'journal').map(k => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </Row>
      {shown('record_date') && (
        <Row icon={<CalendarDays />} label='기록 날짜'>
          <input
            type='date'
            aria-label='기록 날짜'
            className={cn(field, !page.record_date && 'text-faint')}
            value={page.record_date ?? ''}
            disabled={disabled || journal}
            onChange={e => onChange({ record_date: e.target.value || null })}
          />
        </Row>
      )}
      {shown('status') && (
        <Row icon={<Flag />} label='상태'>
          <select
            aria-label='상태'
            className={cn(field, !page.status && 'text-faint')}
            value={page.status ?? ''}
            disabled={disabled}
            onChange={e => onChange({ status: (e.target.value || null) as PageFields['status'] })}>
            <option value=''>비어 있음</option>
            {STATUSES.map(s => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </Row>
      )}
      {shown('tags') && (
        <Row icon={<Hash />} label='태그'>
          <TagEditor tags={page.tags} onChange={tags => onChange({ tags })} disabled={disabled} />
        </Row>
      )}
      {shown('goal_id') && (
        <Row icon={<Rocket />} label='목표'>
          <RecordSelect
            label='목표'
            value={page.goal_id}
            disabled={disabled}
            onChange={goal_id => onChange({ goal_id })}
            options={goals.data?.map(g => ({ id: g.id, label: g.title }))}
          />
        </Row>
      )}
      {shown('project_id') && (
        <Row icon={<Layers />} label='프로젝트'>
          <RecordSelect
            label='프로젝트'
            value={page.project_id}
            disabled={disabled}
            onChange={project_id => onChange({ project_id })}
            options={projects.data?.map(r => ({ id: r.id, label: r.title }))}
          />
        </Row>
      )}
      {shown('application_id') && (
        <Row icon={<Send />} label='지원'>
          <RecordSelect
            label='지원'
            value={page.application_id}
            disabled={disabled}
            onChange={application_id => onChange({ application_id })}
            options={applications.data?.map(a => ({ id: a.id, label: `${a.company} · ${a.role}` }))}
          />
        </Row>
      )}
      {shown('decision_id') && (
        <Row icon={<Gavel />} label='결정'>
          <RecordSelect
            label='결정'
            value={page.decision_id}
            disabled={disabled}
            onChange={decision_id => onChange({ decision_id })}
            options={decisions.data?.map(d => ({ id: d.id, label: d.title }))}
          />
        </Row>
      )}
      <SharingRows page={page} onChange={onChange} disabled={disabled} />
      <div className='mt-1 flex gap-1'>
        {hidden > 0 && (
          <button
            type='button'
            onClick={() => setShowAll(s => !s)}
            className='inline-flex h-6 w-fit items-center gap-1 rounded px-1.5 text-xs text-faint hover:bg-muted'>
            <ChevronDown className={cn('size-3', showAll && 'rotate-180')} aria-hidden />
            {showAll ? '빈 속성 숨기기' : `속성 ${hidden}개 더 보기`}
          </button>
        )}
        <button
          type='button'
          onClick={() => setOpen(false)}
          className='inline-flex h-6 w-fit items-center gap-1 rounded px-1.5 text-xs text-faint hover:bg-muted'>
          속성 접기
        </button>
      </div>
    </div>
  );
}
