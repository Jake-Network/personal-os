'use client';

import { useMemo } from 'react';

import { useListCareerRecords } from '@/api-client/generated/career/career';
import { useListDecisions } from '@/api-client/generated/memory/memory';
import { useListGoals, useListJobApplications, useListTasks } from '@/api-client/generated/personal-data/personal-data';
import { todayKey } from '@/lib/utils/zoned';

import {
  applicationRecord,
  decisionRecord,
  goalRecord,
  type LiveRecord,
  projectRecord,
  RECORD_KIND,
  recordKey,
  type RecordTable,
  taskRecord,
} from '../record-links';

export interface RecordDirectory {
  records: LiveRecord[];
  byKey: Map<string, LiveRecord>;
  /** For the editor's live mention chips, keyed `${table}:${id}`. */
  labels: Record<string, string>;
  icons: Record<string, string>;
  details: Record<string, string | null>;
  /** Tables whose list has loaded: a record of one of them that is not listed no longer exists. */
  resolved: ReadonlySet<string>;
  /** Tables whose list failed to load: their mentions show the stored label, not "not found". */
  failed: RecordTable[];
}

/**
 * Current goals, tasks, projects, applications and decisions, for live mention cards and the '@' picker. These are the
 * same queries (and cache) the record screens use, so an edit there shows here without a reload.
 */
export function useRecordDirectory(enabled = true): RecordDirectory {
  const query = { query: { enabled } };
  const goals = useListGoals(query);
  const tasks = useListTasks(query);
  const projects = useListCareerRecords({ kind: 'project' }, query);
  const applications = useListJobApplications(query);
  const decisions = useListDecisions(query);
  const today = todayKey();
  const [goalRows, taskRows, projectRows, applicationRows, decisionRows] = [goals.data, tasks.data, projects.data, applications.data, decisions.data];
  const errors = [goals.isError, tasks.isError, projects.isError, applications.isError, decisions.isError].join();

  return useMemo(() => {
    const failedFlags = errors.split(',').map(flag => flag === 'true');
    const sources: [RecordTable, LiveRecord[] | undefined][] = [
      ['goals', goalRows?.map(row => goalRecord(row, today))],
      ['tasks', taskRows?.map(row => taskRecord(row, today))],
      ['career_records', projectRows?.map(row => projectRecord(row))],
      ['job_applications', applicationRows?.map(row => applicationRecord(row))],
      ['decision_journal', decisionRows?.map(row => decisionRecord(row, today))],
    ];
    const records: LiveRecord[] = [];
    const resolved = new Set<string>();
    const failed: RecordTable[] = [];
    sources.forEach(([table, rows], index) => {
      if (rows) {
        resolved.add(table);
        records.push(...rows);
      } else if (failedFlags[index]) failed.push(table);
    });
    const byKey = new Map(records.map(record => [recordKey(record.table, record.id), record]));
    const labels: Record<string, string> = {};
    const icons: Record<string, string> = {};
    const details: Record<string, string | null> = {};
    for (const [key, record] of byKey) {
      labels[key] = record.title;
      icons[key] = RECORD_KIND[record.table].icon;
      details[key] = record.detail;
    }
    return { records, byKey, labels, icons, details, resolved, failed };
  }, [goalRows, taskRows, projectRows, applicationRows, decisionRows, errors, today]);
}
