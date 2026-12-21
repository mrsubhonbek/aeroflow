import { buildIndex, findRotations, type Request, type Result } from './rotations';

let records: ReturnType<typeof buildIndex>;

self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { id, schedule, query } = data;
  if (schedule) records = buildIndex(schedule);
  const order = findRotations(records, query);
  const result: Result = { id, order };
  self.postMessage(result, { transfer: [order.buffer] });
};
