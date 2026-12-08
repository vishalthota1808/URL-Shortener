
import http from 'k6/http';
import { check } from 'k6';

export const options = {
  vus: 10,
  duration: '30s',
  maxRedirects: 0,
};

export default function () {
  const response = http.get('http://localhost:3000/TqHYCcr');

  check(response, {
    'status is 302': (r) => r.status === 302,
  });
}
