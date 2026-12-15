import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApiError,
  apiRequest,
  apiUrl,
  downloadFile,
  extractFilenameFromDisposition,
  normalizeApiBaseUrl,
  setRuntimeApiBaseUrl,
  setUnauthorizedHandler,
} from '../src/lib/api.ts';
import { buildExpenseSavePayload, type ExpenseFormState } from '../src/lib/expensePayloads.ts';

test('normalizeApiBaseUrl and runtime desktop API URL override resolve split origins cleanly', () => {
  setRuntimeApiBaseUrl(null);
  assert.equal(normalizeApiBaseUrl('https://api.prisha.example/api/'), 'https://api.prisha.example');
  assert.equal(normalizeApiBaseUrl('ftp://invalid.example'), '');

  setRuntimeApiBaseUrl('https://desktop-api.prisha.example/');
  assert.equal(apiUrl('/api/orders'), 'https://desktop-api.prisha.example/api/orders');
  setRuntimeApiBaseUrl(null);
});

test('authenticated Blob download sends credentials, parses Content-Disposition, revokes URL, and handles 401 errors', async () => {
  setRuntimeApiBaseUrl('https://api.prisha.example');
  let triggeredUrl = '';
  let triggeredFilename = '';
  const revoked: string[] = [];
  let unauthCalled = 0;

  setUnauthorizedHandler(() => {
    unauthCalled += 1;
  });

  const okRes = await downloadFile('/api/reports/all-orders/export?format=xlsx', 'fallback.xlsx', {
    fetchFn: async (_input, init) => {
      assert.equal(init?.credentials, 'include');
      return new Response(new Blob(['PK-mock-xlsx'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), {
        status: 200,
        headers: {
          'Content-Disposition': 'attachment; filename="prisha-all-orders.xlsx"',
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      });
    },
    createObjectUrl: () => 'blob:https://app.prisha.example/test-obj-1',
    revokeObjectUrl: url => { revoked.push(url); },
    triggerDownload: (url, name) => {
      triggeredUrl = url;
      triggeredFilename = name;
    },
  });

  assert.equal(okRes.filename, 'prisha-all-orders.xlsx');
  assert.equal(triggeredUrl, 'blob:https://app.prisha.example/test-obj-1');
  assert.equal(triggeredFilename, 'prisha-all-orders.xlsx');

  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.deepEqual(revoked, ['blob:https://app.prisha.example/test-obj-1']);

  await assert.rejects(
    downloadFile('/api/system/backup/json', 'backup.json', {
      fetchFn: async () => new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401 }),
    }),
    err => err instanceof ApiError && err.status === 401 && err.message === 'Authentication required'
  );
  assert.equal(unauthCalled, 1);

  assert.equal(
    extractFilenameFromDisposition(`attachment; filename*=UTF-8''invoice%202026.pdf`, 'fallback.pdf'),
    'invoice 2026.pdf'
  );
  assert.equal(extractFilenameFromDisposition(`attachment; filename="../../evil.pdf"`, 'fallback.pdf'), 'evil.pdf');

  setRuntimeApiBaseUrl(null);
});

test('Electron bridge strips token from login JSON response and never leaves it on window globals', async () => {
  const prevWindow = (globalThis as any).window;
  const prevFetch = globalThis.fetch;
  let capturedToken = '';
  let clearedCount = 0;

  (globalThis as any).window = {
    prishaDesktop: {
      isDesktopApp: true,
      getConfigSync: () => ({ appUrl: 'https://app.example.com', apiUrl: 'https://api.example.com' }),
      setAuthToken: async (token: string) => {
        capturedToken = token;
        return { saved: true };
      },
      clearAuthToken: async () => {
        clearedCount += 1;
        return { ok: true };
      },
    },
  };

  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://api.example.com/api/auth/login');
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers['X-Client-Type'], 'desktop-native');
    return new Response(JSON.stringify({ admin: { id: 'a1' }, token: 'secret-raw-token' }), { status: 200 });
  };

  try {
    const loginResult = await apiRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(capturedToken, 'secret-raw-token');
    assert.equal('token' in loginResult, false);
    assert.equal((globalThis as any).window.__AUTH_TOKEN__, undefined);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
  assert.equal(clearedCount, 0);
});

test('buildExpenseSavePayload handles creation without receipt, multipart order clearing with replacement receipt, and receipt removal', () => {
  const baseForm: ExpenseFormState = {
    title: 'Stage Lighting Freight',
    expenseDate: '2026-12-09',
    category: 'Travel',
    amountInr: '1500',
    paymentMethod: 'UPI',
    paidTo: 'Fleet Vendor',
    orderId: 'order-1',
    description: 'Venue delivery',
    editReason: '',
  };

  const jsonCreate = buildExpenseSavePayload({
    editingId: null,
    form: baseForm,
    amountPaise: 150000,
    receiptFile: null,
  });
  assert.equal(jsonCreate.method, 'POST');
  assert.deepEqual((jsonCreate.body as Record<string, unknown>).orderId, 'order-1');

  const unlinkedWithNewReceipt = buildExpenseSavePayload({
    editingId: 'exp-1',
    form: { ...baseForm, orderId: '', description: '' },
    amountPaise: 150000,
    receiptFile: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
  });
  assert.equal(unlinkedWithNewReceipt.method, 'PUT');
  assert.ok(unlinkedWithNewReceipt.body instanceof FormData);
  assert.equal((unlinkedWithNewReceipt.body as FormData).get('orderId'), '');
  assert.equal((unlinkedWithNewReceipt.body as FormData).get('description'), '');

  const removedReceiptEdit = buildExpenseSavePayload({
    editingId: 'exp-1',
    form: baseForm,
    amountPaise: 150000,
    receiptFile: null,
    removeReceipt: true,
  });
  assert.equal((removedReceiptEdit.body as Record<string, unknown>).removeReceipt, true);
});
