import { parseLogEntry } from '../../data-marts/edit/components/DataMartRunHistoryView/utils';

/** The error that failed a run, as text: the connector's own failure when it sent one, being the shortest */
export function runErrorText(errors: string[] | null | undefined): string | undefined {
  const parsed = (errors ?? []).map((e, i) => parseLogEntry(e, i, true));
  return (parsed.find(e => e.metadata?.eventType === 'CONTROL') ?? parsed.at(0))?.message;
}
