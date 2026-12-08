import { check } from 'k6';
import http from 'k6/http';
import { baseUrl, devK6Options } from '@govuk-connect/dev/k6';

// The shared thresholds (errors under 1%, p95 under 500ms) plus this route's load.
export const options = devK6Options({ vus: 5, duration: '10s' });

export default function dynamoHandler(): void {
  const response = http.get(`${baseUrl()}/dynamo-items`);
  check(response, { 'lists items': (r) => r.status === 200 });
}
