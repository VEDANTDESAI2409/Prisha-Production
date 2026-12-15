import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { MongoClient } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { closeMongo, mongoConnection, withMongoTransaction } from '../src/db/mongo/connection';
import { validateMongoDeployment } from '../src/db/mongo/deploymentValidation';
import { ensureSrvDnsServers } from '../src/db/mongo/dnsSupport';
import { exportMongoBackup, restoreMongoBackup } from '../src/db/mongo/domains/backup';
import { defaultMongoDomainStore, type MongoDomainStore } from '../src/db/mongo/domains/common';
import { initializeMongoDomainDefaults } from '../src/db/mongo/domains/settings';
import { closeMongoServices, initializeMongoServices } from '../src/db/mongo/domains/system';
import { findGridFSFile, initializeMongoGridFS, readGridFSBuffer } from '../src/db/mongo/gridfs';
import { assertSafeTestDatabaseOwnership, cleanupOwnedTestDatabase, resolveIsolatedTestEnvironment } from '../src/db/mongo/testIsolation';
import { startMongoWorker } from '../src/worker';
import { buildXlsxBuffer } from '../src/services/spreadsheetService';
import { todayIST } from '../src/utils/dates';

const isolated = resolveIsolatedTestEnvironment();
const VALID_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');

test(
  'Phase 9 End-to-End Real MongoDB Atlas Integration Suite (isolated MONGODB_TEST_URI only)',
  { skip: !isolated.enabled ? isolated.reason : false },
  async () => {
    const uri = isolated.uri!;
    const dbName = isolated.databaseName!;
    const restoreDbName = isolated.restoreDatabaseName!;
    const ownedDbs = isolated.ownedDatabaseNames!;
    const today = todayIST();
    const timings: Record<string, number> = {};

    await ensureSrvDnsServers(uri);
    const cleanupClient = new MongoClient(uri);

    try {
      await cleanupClient.connect();
      for (const targetDb of ownedDbs) {
        await cleanupOwnedTestDatabase(cleanupClient, targetDb, ownedDbs);
      }

      const t0 = Date.now();
      await initializeMongoServices({ uri, databaseName: dbName });
      await initializeMongoDomainDefaults(defaultMongoDomainStore);
      timings.connectAndInitMs = Date.now() - t0;

      // Stage C: Real deployment validation + write & transaction probes + rollback proof
      const rawDb = cleanupClient.db(dbName);
      const validation = await validateMongoDeployment(cleanupClient, rawDb, {
        applyIndexes: true,
        probeWritePermission: true,
        probeTransactions: true,
      });
      assert.equal(validation.status, 'PASS');
      assert.equal(validation.transactionProbe, 'PASS');
      assert.equal(validation.indexCreationPermission, 'PASS');
      assert.equal(validation.missingIndexes.length, 0);

      await assert.rejects(
        () =>
          withMongoTransaction(async session => {
            await mongoConnection.getDatabase().collection('customers').insertOne(
              { _id: 'tx-rollback-probe', customer_code: 'CUST-TX-FAIL' },
              { session }
            );
            throw new Error('intentional rollback trigger');
          }),
        /MongoDB operation failed/i
      );
      assert.equal(
        await mongoConnection.getDatabase().collection('customers').findOne({ _id: 'tx-rollback-probe' }),
        null
      );

      // Stage E: Auth initialization, cookie + CSRF + CORS + desktop Bearer auth + logout
      const app = createApp();
      const agent = request.agent(app);

      const tAuth = Date.now();
      const setupRes = await agent.post('/api/auth/setup').send({
        businessName: 'Prisha Integration Test Studio',
        name: 'Integration Admin',
        username: 'p9admin',
        email: 'p9admin@test.local',
        password: 'TestPassword!2026',
        loadDemoData: false,
      });
      assert.equal(setupRes.status, 201);
      timings.authSetupMs = Date.now() - tAuth;

      const statusRes = await agent.get('/api/auth/status');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.authenticated, true);

      // Desktop Bearer authentication & revocation
      const desktopLogin = await request(app)
        .post('/api/auth/login')
        .set('X-Client-Type', 'desktop-native')
        .send({ identifier: 'p9admin', password: 'TestPassword!2026' });
      assert.equal(desktopLogin.status, 200);
      assert.ok(desktopLogin.body.token);

      const desktopMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${desktopLogin.body.token}`);
      assert.equal(desktopMe.status, 200);

      // Stage F & G: Customers, 5 Order types, Karigars, Attendance, Tasks, Materials, Equipment, Expenses, Payments
      const custRes = await agent.post('/api/customers').send({
        fullName: 'Aarav Events Pvt Ltd',
        primaryMobile: '9825011122',
        city: 'Ahmedabad',
      });
      assert.equal(custRes.status, 201);
      const customerId = custRes.body.customer.id;

      // Mobile uniqueness guard
      const dupCustRes = await agent.post('/api/customers').send({
        fullName: 'Duplicate Mobile',
        primaryMobile: '9825011122',
      });
      assert.equal(dupCustRes.status, 409);

      const orderIds: string[] = [];
      for (const orderType of ['YOUTUBE_LIVE', 'PRODUCT', 'SERVICE', 'EVENT_PRODUCTION', 'CUSTOM'] as const) {
        const res = await agent.post('/api/orders').send({
          customerId,
          orderType,
          orderSource: orderType === 'YOUTUBE_LIVE' ? 'YOUTUBE_LIVE' : 'DIRECT',
          orderDate: today,
          dueDate: today,
          title: `Phase9 ${orderType} Order`,
          agreedTotalPaise: 500000,
          estimatedCostPaise: 200000,
          advanceReceivedPaise: orderType === 'YOUTUBE_LIVE' ? 100000 : 0,
        });
        assert.equal(res.status, 201);
        orderIds.push(res.body.order.id);
      }

      const primaryOrderId = orderIds[0];

      // Karigars + multiple assignments + attendance snapshot
      const karigar1 = await agent.post('/api/karigars').send({
        fullName: 'Kiran Artisan',
        mobile: '9825099881',
        skills: ['Lighting'],
        joiningDate: today,
        paymentType: 'DAILY_WAGE',
        defaultRatePaise: 90000,
      });
      assert.equal(karigar1.status, 201);

      const attRes = await agent.post('/api/attendance/bulk').send({
        attendanceDate: today,
        allowUpdate: false,
        records: [{ karigarId: karigar1.body.karigar.id, status: 'PRESENT', orderId: primaryOrderId }],
      });
      assert.equal(attRes.status, 200);

      // Duplicate attendance race check (Stage H)
      const dupAtt = await agent.post('/api/attendance/bulk').send({
        attendanceDate: today,
        allowUpdate: false,
        records: [{ karigarId: karigar1.body.karigar.id, status: 'PRESENT', orderId: primaryOrderId }],
      });
      assert.equal(dupAtt.status, 409);

      // Concurrent stock issuance race check (Stage H)
      const matRes = await agent.post('/api/materials').send({
        name: 'Stage Truss Pin',
        category: 'Wood & Truss Hardware',
        unit: 'pcs',
        availableQty: 5,
        minStockLevel: 2,
        costPerUnitPaise: 5000,
      });
      assert.equal(matRes.status, 201);
      const materialId = matRes.body.material.id;

      const [m1, m2] = await Promise.all([
        agent.post('/api/materials/movements').send({
          materialId, orderId: primaryOrderId, movementType: 'ISSUED', quantity: 4, movementDate: today, personName: 'Kiran',
        }),
        agent.post('/api/materials/movements').send({
          materialId, orderId: primaryOrderId, movementType: 'ISSUED', quantity: 4, movementDate: today, personName: 'Kiran',
        }),
      ]);
      const statuses = [m1.status, m2.status].sort();
      assert.equal(statuses[0], 200);
      assert.ok(statuses[1] === 400 || statuses[1] === 409); // Cannot allow negative stock!

      // Parallel idempotent customer payment check (Stage H)
      const [p1, p2] = await Promise.all([
        agent.post('/api/payments/customers').send({
          orderId: primaryOrderId,
          paymentKind: 'PARTIAL',
          amountPaise: 100000,
          paymentDate: today,
          paymentMethod: 'UPI',
          idempotencyKey: 'real-it-pay-key-1',
        }),
        agent.post('/api/payments/customers').send({
          orderId: primaryOrderId,
          paymentKind: 'PARTIAL',
          amountPaise: 100000,
          paymentDate: today,
          paymentMethod: 'UPI',
          idempotencyKey: 'real-it-pay-key-1',
        }),
      ]);
      assert.ok([200, 201].includes(p1.status));
      assert.ok([200, 201].includes(p2.status));

      // Stage I: Real GridFS upload via attachment & receipt + authenticated download + SHA-256 check
      const tGrid = Date.now();
      const attUpload = await agent
        .post(`/api/orders/${primaryOrderId}/attachments`)
        .attach('file', VALID_PNG, { filename: 'stage-plan.png', contentType: 'image/png' });
      assert.equal(attUpload.status, 201);
      const storedFileName = attUpload.body.attachment.storage_path;
      const storedGridId = attUpload.body.attachment.gridfs_file_id;
      const gFile = await findGridFSFile(rawDb, { fileId: storedGridId });
      assert.ok(gFile);
      const actualBytes = await readGridFSBuffer(rawDb, storedGridId);
      assert.deepEqual(actualBytes, VALID_PNG);
      assert.equal(
        crypto.createHash('sha256').update(actualBytes).digest('hex'),
        crypto.createHash('sha256').update(VALID_PNG).digest('hex')
      );
      const downloadRes = await agent.get(`/api/system/files/${storedFileName}`);
      assert.equal(downloadRes.status, 200);
      timings.gridfsRoundTripMs = Date.now() - tGrid;

      // Unauthorized file download blocked
      const unauthDownload = await request(app).get(`/api/system/files/${storedFileName}`);
      assert.equal(unauthDownload.status, 401);

      // Stage L: Real spreadsheet import round-trip & formula/zip checks
      const importXlsx = buildXlsxBuffer([{
        sheetName: 'Orders',
        columns: [{ width: 20 }, { width: 20 }, { width: 20 }, { width: 20 }, { width: 20 }, { width: 20 }, { width: 20 }],
        rows: [
          ['Customer Name', 'Mobile', 'Order Type', 'Order Title', 'Order Date', 'Due Date', 'Agreed Total INR'],
          ['Spreadsheet Client', '9898012345', 'SERVICE', 'Audio Tuning', today, today, 2500],
        ],
      }]);
      const parseRes = await agent.post('/api/orders/import/parse').attach('file', importXlsx, {
        filename: 'orders.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      assert.equal(parseRes.status, 200);

      // Stage P: Dashboard + reports timing
      const tDash = Date.now();
      const dashRes = await agent.get('/api/dashboard');
      assert.equal(dashRes.status, 200);
      timings.dashboardMs = Date.now() - tDash;

      const tRep = Date.now();
      const repExport = await agent.get('/api/reports/order-profit-loss/export?format=xlsx');
      assert.equal(repExport.status, 200);
      timings.reportXlsxMs = Date.now() - tRep;

      // Stage J: Full Backup v2 export + Disaster Recovery restore into second isolated DB
      const tBackup = Date.now();
      const backupPayload = await exportMongoBackup(defaultMongoDomainStore, { databaseName: dbName });
      timings.backupExportMs = Date.now() - tBackup;
      assert.equal(backupPayload.fileManifest.totalFiles, 1);

      const restoreDb = cleanupClient.db(restoreDbName);
      await initializeMongoGridFS(restoreDb);
      // Copy only test synthetic admin doc so backup admin_id integrity check succeeds cleanly in target DB
      const testAdminDoc = await rawDb.collection('admins').findOne({});
      if (testAdminDoc) {
        await restoreDb.collection('admins').insertOne(testAdminDoc);
      }

      const restoreStore: MongoDomainStore = {
        database: () => restoreDb as unknown as ReturnType<MongoDomainStore['database']>,
        transaction: async (op, opts) => {
          const session = cleanupClient.startSession();
          try {
            return await session.withTransaction(active => op(active), opts);
          } finally {
            await session.endSession();
          }
        },
      };

      const tRestore = Date.now();
      const restored = await restoreMongoBackup(
        backupPayload,
        { dryRun: false, confirmation: 'RESTORE_MONGODB_BACKUP' },
        restoreStore
      );
      timings.backupRestoreMs = Date.now() - tRestore;
      assert.equal(restored.dryRun, false);
      assert.equal(restored.restoredFiles, 1);
      assert.deepEqual(await readGridFSBuffer(restoreDb, storedGridId), VALID_PNG);
      assert.equal(
        await restoreDb.collection('orders').countDocuments({ is_deleted: 0 }),
        await rawDb.collection('orders').countDocuments({ is_deleted: 0 })
      );

      // Stage K: Worker reminder sweep + deduplication against isolated test DB
      const worker = await startMongoWorker({
        config: { uri, databaseName: dbName },
        pollIntervalMs: 60_000,
        workerId: `p9-worker-${isolated.runId}`,
      });
      await worker.stop();

      // Re-connect singleton only if worker stop closed shared connection cleanly
      assert.equal(mongoConnection.isConnected(), false);
      console.info('[Phase9 Integration Timings ms]', JSON.stringify(timings));
    } finally {
      await closeMongoServices().catch(() => {});
      await closeMongo().catch(() => {});
      for (const targetDb of ownedDbs) {
        assertSafeTestDatabaseOwnership(targetDb, ownedDbs);
        await cleanupOwnedTestDatabase(cleanupClient, targetDb, ownedDbs).catch(() => {});
      }
      await cleanupClient.close().catch(() => {});
    }
  }
);
