import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runHttpCheck } from '../../../src/checks/http.js';
import type { HttpCriterion } from '../../../src/types.js';
import { makeTempDir } from '../../helpers/repo.js';
import { startStub } from '../../helpers/stub-server.js';
import { makeCtx } from './helpers.js';

async function run(c: Omit<HttpCriterion, 'id' | 'type'>, root: string, secrets = []) {
  return runHttpCheck({ id: 'h', type: 'http', ...c }, makeCtx(root, null, null, secrets));
}

test('http: PASS on 200 with bodyContains', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((_req, res) => {
    res.statusCode = 200;
    res.end('all healthy');
  });
  try {
    const r = await run({ url: `${stub.url}/health`, expect: { status: 200, bodyContains: 'healthy' } }, dir.dir);
    assert.equal(r.verdict, 'PASS');
    assert.match(r.reason, /→ 200/);
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: FAIL on 503 when 200 was expected', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((_req, res) => {
    res.statusCode = 503;
    res.end('down');
  });
  try {
    const r = await run({ url: `${stub.url}/x`, expect: { status: 200 } }, dir.dir);
    assert.equal(r.verdict, 'FAIL');
    assert.equal(r.reason, 'expected 200, got 503');
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: FAIL on a body mismatch', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((_req, res) => {
    res.statusCode = 200;
    res.end('ok');
  });
  try {
    const r = await run({ url: stub.url, expect: { bodyContains: 'nope' } }, dir.dir);
    assert.equal(r.verdict, 'FAIL');
    assert.equal(r.reason, 'body lacks "nope"');
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: a redirect is not followed (3xx is the observed status)', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((_req, res) => {
    res.statusCode = 302;
    res.setHeader('location', '/elsewhere');
    res.end();
  });
  try {
    const r = await run({ url: `${stub.url}/x`, expect: { status: 200 } }, dir.dir);
    assert.equal(r.verdict, 'FAIL');
    assert.equal(r.reason, 'expected 200, got 302');
    assert.equal(stub.requests.length, 1);
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: a closed port is UNVERIFIED (connection refused)', async () => {
  const dir = await makeTempDir();
  const stub = await startStub();
  const url = stub.url;
  await stub.close();
  try {
    const r = await run({ url }, dir.dir);
    assert.equal(r.verdict, 'UNVERIFIED');
    assert.equal(r.reason, 'connection refused');
  } finally {
    dir.cleanup();
  }
});

test('http: a pre-header hang hits the total deadline', async () => {
  const dir = await makeTempDir();
  const stub = await startStub(() => {
    // never respond
  });
  try {
    const r = await run({ url: stub.url, timeoutMs: 200 }, dir.dir);
    assert.equal(r.verdict, 'UNVERIFIED');
    assert.equal(r.reason, 'timed out after 0.2s');
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: a trickling 200 response body still hits the total deadline', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('partial ');
    // never finish body
  });
  try {
    const r = await run(
      { url: stub.url, timeoutMs: 200, expect: { status: 200, bodyContains: 'complete' } },
      dir.dir,
    );
    assert.equal(r.verdict, 'UNVERIFIED');
    assert.equal(r.reason, 'timed out after 0.2s');
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: a mid-body socket reset after 200 headers settles as UNVERIFIED', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((req, res) => {
    res.writeHead(200, { 'content-length': '100' });
    res.write('12345');
    setTimeout(() => req.socket.destroy(), 20);
  });
  try {
    const raced = await Promise.race([
      run({ url: stub.url, timeoutMs: 500 }, dir.dir),
      new Promise<'HUNG'>((resolve) => setTimeout(() => resolve('HUNG'), 1000)),
    ]);
    assert.notEqual(raced, 'HUNG', 'runHttpCheck hung on mid-body socket reset');
    if (raced !== 'HUNG') {
      assert.equal(raced.verdict, 'UNVERIFIED');
    }
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: 1 MiB body cap counts bytes (not UTF-16 units) on multibyte UTF-8', async () => {
  const dir = await makeTempDir();
  const payload = 'あ'.repeat(400_000); // 1,200,000 UTF-8 bytes (> 1 MiB), 400,000 UTF-16 units
  const stub = await startStub((_req, res) => {
    res.statusCode = 200;
    res.end(payload);
  });
  try {
    const r = await run(
      { url: stub.url, expect: { status: 200, bodyContains: 'missing-needle' } },
      dir.dir,
    );
    assert.equal(r.verdict, 'UNVERIFIED');
    assert.equal(r.reason, 'body lacks "missing-needle"');
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: an unset header env var is UNVERIFIED', async () => {
  const dir = await makeTempDir();
  const stub = await startStub();
  const name = 'ARC_TEST_DEFINITELY_UNSET_TOKEN';
  delete process.env[name];
  try {
    const r = await run(
      { url: stub.url, headers: { Authorization: { env: name } } },
      dir.dir,
    );
    assert.equal(r.verdict, 'UNVERIFIED');
    assert.equal(r.reason, `env ${name} not set`);
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: sends {env} header values but never prints them', async () => {
  const dir = await makeTempDir();
  const token = ['s3cr3t', 'header', 'value'].join('-');
  process.env.ARC_HEADER_TOKEN = token;
  const stub = await startStub((_req, res) => {
    res.statusCode = 200;
    res.end('ok');
  });
  try {
    const r = await run(
      { url: stub.url, headers: { Authorization: { env: 'ARC_HEADER_TOKEN' } } },
      dir.dir,
    );
    assert.equal(r.verdict, 'PASS');
    assert.equal(stub.requests[0]?.headers.authorization, token);
    assert.ok(!r.evidence.includes(token));
    assert.ok(!r.reason.includes(token));
  } finally {
    delete process.env.ARC_HEADER_TOKEN;
    await stub.close();
    dir.cleanup();
  }
});

test('http: sets a user-agent by default', async () => {
  const dir = await makeTempDir();
  const stub = await startStub();
  try {
    const r = await run({ url: stub.url }, dir.dir);
    assert.equal(r.verdict, 'PASS');
    assert.match(String(stub.requests[0]?.headers['user-agent']), /^agent-receipt-check\//);
  } finally {
    await stub.close();
    dir.cleanup();
  }
});

test('http: evidence never includes the body', async () => {
  const dir = await makeTempDir();
  const stub = await startStub((_req, res) => {
    res.statusCode = 200;
    res.end('BODY-SECRET-VALUE');
  });
  try {
    const r = await run({ url: stub.url, expect: { bodyContains: 'BODY-SECRET-VALUE' } }, dir.dir);
    assert.equal(r.verdict, 'PASS');
    assert.ok(!r.evidence.includes('BODY-SECRET-VALUE'));
    assert.ok(!r.reason.includes('BODY-SECRET-VALUE'));
  } finally {
    await stub.close();
    dir.cleanup();
  }
});
